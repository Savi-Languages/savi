import {
  emptyReadingProgress,
  readingSummary,
} from "../../../packages/ui/src/lib/reading";
import type { ReadingQaFixture } from "./readingFixture";
import type { ReadingQaRequest } from "./readingRequests";
export function serveReadingRecords(
  fixture: ReadingQaFixture,
  request: ReadingQaRequest,
): Response | Promise<Response> | undefined {
  const { fixtureOptions, respond, localDictionary, previewTokens } = fixture;
  const { path, method, body, url } = request;
  if (path === "/v2/reading" && method === "GET" && fixture.failReadingOnce) {
    fixture.failReadingOnce = false;
    return new Response(null, { status: 404 });
  }
  if (
    fixtureOptions.get("failReading") === "missing" &&
    (path === "/v2/reading" || path.startsWith("/v2/reading/"))
  )
    return new Response(null, { status: 404 });
  if (path === "/v2/reading" && method === "GET")
    return (async () => {
      if (document.documentElement.dataset.qaDenyLibrary === "true")
        return respond({ error: "Please sign in to view your books." }, 403);
      if (fixtureOptions.has("holdLibrary")) {
        document.documentElement.dataset.qaHoldingLibrary = "true";
        await new Promise<void>((resolve) =>
          window.addEventListener("qa-release-library", () => resolve(), {
            once: true,
          }),
        );
      }
      return respond({
        books: fixture.records.map(readingSummary),
        capabilities: fixtureOptions.has("oldReadingServer")
          ? []
          : ["episode-reading-v1"],
      });
    })();
  if (path === "/v2/reading" && method === "POST") {
    const old = fixture.records.find((r) => r.document.id === body.id);
    if (old) return respond(old);
    const r = {
      document: body,
      progress: emptyReadingProgress(),
      version: 1,
      updatedAtMs: Date.now(),
    };
    fixture.records.push(r);
    localStorage.setItem(
      "savi.qa.reading.remote",
      JSON.stringify(fixture.records),
    );
    return respond(r, 201);
  }
  if (path.startsWith("/v2/reading/"))
    return (async () => {
      const id = path.split("/")[3];
      const record = fixture.records.find((r) => r.document.id === id);
      if (!record) return respond({ error: "Not found" }, 404);
      if (path.endsWith("/evidence")) {
        if (fixtureOptions.has("evidenceOffline"))
          return respond({ error: "Word analysis offline" }, 503);
        const offset = Number(url.searchParams.get("offset")),
          count = Number(url.searchParams.get("count"));
        if (localDictionary) {
          return respond({
            sentences: await Promise.all(
              record.document.sentences
                .slice(offset, offset + count)
                .map(async (s, i) => ({
                  index: offset + i,
                  tokens: await previewTokens(s.text),
                })),
            ),
            baseline: "preview_no_learning_history",
            ankiObservedAtMs: null,
          });
        }
        return respond({
          sentences: record.document.sentences
            .slice(offset, offset + count)
            .map((s, i) => ({
              index: offset + i,
              tokens:
                fixtureOptions.has("colorStates") && offset + i === 0
                  ? [
                      {
                        text: "雨",
                        lemma: "雨",
                        reading: "あめ",
                        status: "known",
                        reportable: true,
                      },
                      {
                        text: "が",
                        lemma: "が",
                        status: "encountered",
                        reportable: false,
                      },
                      {
                        text: "止んだ",
                        lemma: "止む",
                        reading: "やんだ",
                        status: "studied",
                        reportable: true,
                      },
                      { text: "。" },
                    ]
                  : s.words?.length
                    ? [
                        {
                          text: s.words[0].text,
                          lemma: s.words[0].text,
                          reading: s.words[0].reading,
                          status: "known",
                          reportable: true,
                        },
                        { text: s.text.slice(s.words[0].text.length) },
                      ]
                    : [{ text: s.text }],
            })),
          baseline: "recorded_history_complete",
          ankiObservedAtMs: Date.now(),
        });
      }
      if (method === "PUT") {
        if (fixture.conflictOnce) {
          fixture.conflictOnce = false;
          record.version++;
          record.progress = { ...record.progress, sentence: 7, bookmarks: [7] };
          localStorage.setItem(
            "savi.qa.reading.remote",
            JSON.stringify(fixture.records),
          );
          sessionStorage.setItem("qa.cloud-version", String(record.version));
        }
        if (body.expectedVersion !== record.version)
          return respond(
            {
              error:
                "Progress changed on another device. Reload before saving.",
            },
            409,
          );
        record.progress = body.progress;
        record.version++;
        record.updatedAtMs = Date.now();
        localStorage.setItem(
          "savi.qa.reading.remote",
          JSON.stringify(fixture.records),
        );
      }
      if (url.searchParams.get("compact") === "true") {
        const { progress, updatedAtMs, version } = record;
        return respond({ progress, updatedAtMs, version });
      }
      return respond(record);
    })();
  return undefined;
}
