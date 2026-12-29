export class ApiError extends Error {
  constructor(
    /** HTTP status, or 0 when the request never reached a server (network
     *  failure: host down, DNS, offline, CORS). */
    public readonly status: number,
    message: string,
    /** The requested URL, so callers can tell WHICH backend failed. */
    public readonly url?: string,
    /** The server's own explanation, when it sent one — the `error` field of
     *  the response body, without the surrounding status line.
     *
     *  Kept separately rather than only inside `message` so `describeError`
     *  can show it without parsing its own format back out. It exists because
     *  a 502 reading "server error 502 (localhost:8080)" is unactionable when
     *  the server had already said "no configured model is available". */
    public readonly detail?: string,
    /** The server's own `component`, when it sent one — see CLAUDE.md →
     *  Errors. Absent from a daemon or an older cloud. */
    public readonly component?: string,
    /** The server's own `code`. */
    public readonly code?: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }

  /** No HTTP response came back — the host was unreachable. */
  get unreachable(): boolean {
    return this.status === 0;
  }
}

/** Host[:port] of a URL, for error text ("localhost:4670" ≈ the daemon,
 *  "…run.app" ≈ the cloud). Falls back to the raw string if it won't parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** A clear, granular one-liner for any request error — names the backend host
 *  and the failure kind (unreachable / auth / not-found / server). Callers pair
 *  SUPERSEDED for anything shown to a learner — see CLAUDE.md → Errors.
 *  `toSaviError(e, { component, code })` is the shape every catch block uses
 *  now, because a sentence cannot carry a component, a code, or a detail the
 *  UI can open up. This is kept for the handful of places that genuinely want
 *  one line of prose and nothing more, and for its own tests. */
export function describeError(e: unknown): string {
  if (e instanceof ApiError) {
    const where = e.url ? ` (${hostOf(e.url)})` : "";
    if (e.unreachable)
      return `Couldn't reach the server${where}. Is it running?`;
    if (e.status === 401 || e.status === 403) {
      return `Not authorized${where}. Try signing in again`;
    }
    if (e.status === 404) return `Not found${where}. That endpoint isn't there`;
    // A 5xx the server explained is not a mystery, so do not present it as
    // one. Three stale model ids once surfaced as a bare "server error 502"
    // while the server was already saying exactly which models were gone.
    if (e.status >= 500) {
      return e.detail
        ? `${e.detail}${where}`
        : `Server error ${e.status}${where}`;
    }
    return `Request failed (${e.status})${where}`;
  }
  return e instanceof Error ? e.message : String(e);
}
