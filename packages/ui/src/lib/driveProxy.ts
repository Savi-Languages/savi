// The service worker's /drive-audio proxy, minus the worker globals — so the
// handler the worker actually runs can be driven by a test (sw.ts wires it to
// `fetch` and the page-supplied token).
//
// THE SIZE IS RE-READ ON EVERY REQUEST. A 206 must state the file's total
// (`bytes start-end/TOTAL`), and the media response cannot supply it — see
// driveRange.ts. That total used to be memoized for the worker's lifetime, on
// the theory that a Drive file's size never changes. It does: the background
// index migration (0.76.6) rewrites an episode under the SAME file id, growing
// it. A warm worker then kept describing the new bytes with the old total, so
// the client's "has this file changed since I indexed it?" check (clipPlayback
// `fetchClip`) compared the old total with itself, never fired, and sliced the
// new file with the old index — a clip that "decoded to an empty buffer"
// (PR #84 review).
//
// Re-reading costs nothing in latency in the common case: when a size is
// already known, the media request is issued IN PARALLEL with the size lookup,
// planned against the known size, and its response is used as long as the
// lookup confirms that size. Only a changed size pays a second round trip.

import {
  driveAudioHeaders,
  planDriveRange,
  upstreamRangeHeader,
} from "./driveRange";

export interface DriveProxyDeps {
  /** GET a Drive URL with the bearer (retrying once on a 401 with a fresh
   *  token); `null` when no page could supply a token at all. */
  driveFetch(
    url: string,
    headers: Record<string, string>,
    clientId: string,
    signal?: AbortSignal,
  ): Promise<Response | null>;
  /** Is a token available (held, or pullable from a page)? */
  hasToken(clientId: string): Promise<boolean>;
}

const API = "https://www.googleapis.com/drive/v3/files/";
type SizeResult = { size: number } | { error: number };

function unavailable(status: number) {
  return new Response(`drive audio ${status}`, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
}

export function createDriveAudioProxy(deps: DriveProxyDeps) {
  /** The last size Drive reported per file. A HINT for planning the speculative
   *  media request, and the fallback when a lookup fails — never served
   *  unconfirmed while a lookup can answer. */
  const lastSize = new Map<string, number>();
  /** One lookup in flight per file, shared: an <audio> element or a probe
   *  issuing several ranges at once needs one answer, not several. Removed
   *  once settled, so the NEXT request asks again. */
  const lookups = new Map<string, Promise<SizeResult>>();

  async function readSize(
    fileId: string,
    clientId: string,
  ): Promise<SizeResult> {
    try {
      const res = await deps.driveFetch(
        `${API}${encodeURIComponent(fileId)}?fields=size`,
        {},
        clientId,
      );
      if (!res?.ok) return { error: res?.status || 401 };
      const body = (await res.json()) as { size?: unknown };
      const size = Number(body.size);
      if (!Number.isSafeInteger(size) || size <= 0) return { error: 502 };
      return { size };
    } catch {
      return { error: 502 };
    }
  }

  function fetchMedia(
    fileId: string,
    rangeHeader: string | null,
    clientId: string,
    signal?: AbortSignal,
  ) {
    const headers: Record<string, string> = {};
    if (rangeHeader) headers.range = rangeHeader;
    return deps.driveFetch(
      `${API}${encodeURIComponent(fileId)}?alt=media`,
      headers,
      clientId,
      signal,
    );
  }

  /**
   * Proxy one request. The token rides ONLY as an Authorization header (never a
   * query string — a token in a URL leaks into logs/history); the <audio>
   * element requests a token-free URL and only its page may authenticate.
   *
   * The response is built from scratch, NOT cloned from Drive's:
   * `Content-Range` is invisible on a cross-origin response, so cloning shipped
   * a 206 that had lost it and <audio> refused the source. See driveRange.ts.
   */
  async function serve(
    request: Request,
    fileId: string,
    clientId: string,
  ): Promise<Response> {
    // Resolve the token BEFORE sizing: a tokenless size lookup would fail, and
    // a failed lookup silently degrades the answer to a whole-file 200.
    if (!(await deps.hasToken(clientId))) return unavailable(401);
    const rangeHeader = request.headers.get("range");
    const key = JSON.stringify([clientId, fileId]);
    const known = lastSize.get(key) ?? null;
    const shared = lookups.get(key);
    const sizing = shared ?? readSize(fileId, clientId);
    if (!shared) lookups.set(key, sizing);

    // Speculate on the known size, so confirming it costs no extra round trip.
    const guess = planDriveRange(rangeHeader, known);
    const abort = new AbortController();
    // `undefined` = it threw (or was aborted): not an answer, so re-ask below.
    const speculative =
      guess.kind === "range"
        ? fetchMedia(
            fileId,
            upstreamRangeHeader(guess),
            clientId,
            abort.signal,
          ).catch(() => undefined)
        : null;

    // A normal range requires an authorized media response. A synthetic
    // 416 has no such check, so only this request's lookup can supply it.
    let result = await sizing;
    if (!shared) lookups.delete(key);
    if (
      shared &&
      "size" in result &&
      planDriveRange(rangeHeader, result.size).kind === "unsatisfiable"
    ) {
      result = await readSize(fileId, clientId);
    }
    if ("size" in result) lastSize.set(key, result.size);
    else if ([401, 403, 404].includes(result.error)) lastSize.delete(key);
    const total = "size" in result ? result.size : known;
    const plan = planDriveRange(rangeHeader, total);
    if (plan.kind === "unsatisfiable") {
      abort.abort();
      if ("error" in result) return unavailable(result.error);
      return new Response(null, {
        status: 416,
        headers: {
          "content-range": `bytes */${plan.total}`,
          "cache-control": "private, no-store",
        },
      });
    }

    let res: Response | null | undefined;
    if (speculative && total === known) res = await speculative;
    else abort.abort();
    // The file changed under us (or there was no size to plan with, or the
    // speculative request failed): the guess may cut the new file in the
    // wrong place. Ask for what the confirmed size says.
    if (res === undefined)
      res = await fetchMedia(fileId, upstreamRangeHeader(plan), clientId);
    if (res === null) return unavailable(401);
    if (res.status !== 200 && res.status !== 206)
      return unavailable(res.status);

    // Drive may ignore the Range and answer 200 with the whole file; describe
    // what actually came back, never what we asked for.
    const served =
      plan.kind === "range" && res.status === 206
        ? plan
        : ({ kind: "full" } as const);
    return new Response(res.body, {
      status: served.kind === "range" ? 206 : 200,
      headers: driveAudioHeaders(
        served,
        served.kind === "full" && "error" in result ? null : total,
      ),
    });
  }

  return { serve };
}
