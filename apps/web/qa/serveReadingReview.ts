import type { ReadingQaFixture } from "./readingFixture";
import type { ReadingQaRequest } from "./readingRequests";
export function serveReadingReview(
  fixture: ReadingQaFixture,
  request: ReadingQaRequest,
): Response | Promise<Response> | undefined {
  const {
    respond,
    providerKeys,
    practiceFixture,
    fixtureOptions,
    knownFixtureWords,
    items,
    wordDialog,
  } = fixture;
  const { path, method, body } = request;
  if (path === "/v2/api-keys" && method === "GET")
    return respond({ keys: providerKeys });
  if (path === "/v2/api-keys" && method === "POST" && providerKeys.length) {
    const added = {
      ...providerKeys[0],
      id: "new",
      createdAtMs: 105,
      provider: body.provider,
      key: "••••4573",
    };
    providerKeys.unshift(added);
    return respond(added);
  }
  if (
    practiceFixture &&
    path === "/v2/watch-review/scene" &&
    method === "POST"
  ) {
    if (body.task !== "feedback" && "response" in body)
      throw Error("Only feedback can include a reply.");
    return respond({
      model: "Practice fixture",
      answer: {
        sourceIds: [body.lines[0].id],
        explanation:
          body.task === "search"
            ? "Use お願いします to make a polite request."
            : "",
        prompt: body.task === "prompt" ? "Order a cup of tea." : "",
        feedback:
          body.task === "feedback"
            ? "For a polite request, try 紅茶をお願いします。"
            : "",
        alternatives: [],
      },
    });
  }
  if (
    path === "/v2/watch-review/vocabulary" &&
    fixtureOptions.has("colorStates")
  )
    return respond({
      revision: knownFixtureWords.size,
      entries: Object.fromEntries(
        Array.from(knownFixtureWords, (word) => [word, "known"]),
      ),
    });
  if (
    fixtureOptions.has("auditSaves") &&
    path.startsWith("/v2/watch-review") &&
    method !== "GET"
  ) {
    const key = "qa.bookmark-writes";
    const writes = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    sessionStorage.setItem(
      key,
      JSON.stringify([
        ...writes,
        {
          method,
          path,
          rating: body.rating,
          actionId: body.actionId,
        },
      ]),
    );
  }
  if (path === "/v2/watch-review" && method === "GET") {
    // Known items stay bookmarked even after leaving the practice shelf.
    if (
      fixtureOptions.has("recallPractice") &&
      request.url.searchParams.get("saved") !== "true"
    )
      return respond({ items: [] });
    return respond({ items });
  }
  if (path === "/v2/watch-review" && method === "POST") {
    if (fixture.failBookmark) {
      fixture.failBookmark = false;
      return respond({ error: "Fixture bookmark outage" }, 503);
    }
    if (wordDialog)
      sessionStorage.setItem("qa.saved-word", JSON.stringify(body));
    const item = { ...body, id: "fixture-saved", state: "bookmark" };
    items.push(item);
    return respond(item);
  }
  if (path.startsWith("/v2/watch-review/") && method === "PUT") {
    if (["save_bookmark", "remove_bookmark"].includes(body.rating)) {
      if (fixture.failBookmark) {
        fixture.failBookmark = false;
        return respond({ error: "Fixture bookmark outage" }, 503);
      }
      const row = items.find(
        (v) => (v as { id: string }).id === path.split("/").at(-1),
      ) as { bookmarked?: boolean } | undefined;
      if (!row) return respond({ error: "Unknown bookmark" }, 404);
      row.bookmarked = body.rating === "save_bookmark";
      return respond(row);
    }
    const item = items.at(-1) as { focus?: string } | undefined;
    if (fixtureOptions.has("colorStates") && body.rating === "already_known") {
      if (item?.focus) knownFixtureWords.add(item.focus);
      return respond({ ...item, feedback: "already_known", state: "bookmark" });
    }
    return respond({ ...item, state: "scheduled" });
  }
  if (path === "/v2/ambient/self-audio") return respond({ ok: true });
  return undefined;
}
