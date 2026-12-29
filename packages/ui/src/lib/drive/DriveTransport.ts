import {
  type MintedToken,
  type DriveClientOptions,
  TOKEN_SLACK_MS,
  DriveError,
} from "./model";

export abstract class DriveTransport {
  protected readonly mintToken: () => Promise<MintedToken>;
  protected fetchFn: typeof fetch;
  /** Used for the two upload requests when set; see `setUploadFetchFn`. */
  protected uploadFetchFn: typeof fetch | null = null;
  /** In-memory only — never persisted. */
  private cached: MintedToken | null = null;
  protected generation = 0;
  private pendingToken: Promise<string> | null = null;

  protected checkGeneration(start: number): void {
    if (start !== this.generation) throw new Error("Drive session changed.");
  }

  constructor(options: DriveClientOptions) {
    this.mintToken = options.mintToken;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  }

  setFetchFn(fn: typeof fetch): void {
    this.fetchFn = fn;
  }

  /** A fetch for uploads only: the session start and the PUT of the bytes.
   *
   *  Desktop routes Drive through the Tauri HTTP plugin, which sends a
   *  request body to Rust as a JSON array of numbers, one per byte — a
   *  50 MB episode became a ~200 MB string each way, and the webview froze
   *  at 1.8 GB while it was built. Uploads are the one place bodies are
   *  that large, so desktop sends them through the webview's own fetch.
   *  Google answers CORS for the webview's origin. If this fetch cannot
   *  start a session (a network/CORS error, or a session URL it cannot
   *  read), the upload falls back to `fetchFn` whole. */
  setUploadFetchFn(fn: typeof fetch | null): void {
    this.uploadFetchFn = fn;
  }

  /** Drop the cached token (on sign-out / disconnect). */
  clearToken(): void {
    this.generation++;
    this.cached = null;
    this.pendingToken = null;
  }

  /** A valid access token, minting (or re-minting near expiry) as needed. */
  async accessToken(now: number = Date.now()): Promise<string> {
    if (this.cached && this.cached.expiresAtMs - TOKEN_SLACK_MS > now) {
      return this.cached.accessToken;
    }
    const start = this.generation;
    this.pendingToken ??= this.mintToken()
      .then((token) => {
        this.checkGeneration(start);
        this.cached = token;
        return token.accessToken;
      })
      .finally(() => {
        if (start === this.generation) this.pendingToken = null;
      });
    return this.pendingToken;
  }

  /** A 401 invalidates the token, while the account stays signed in. */
  renewAccessToken(rejectedToken?: string): Promise<string> {
    if (!rejectedToken || this.cached?.accessToken === rejectedToken)
      this.cached = null;
    return this.accessToken();
  }

  /** One Drive request with a single auto-remint-on-401 retry. */
  protected async driveFetch(
    url: string,
    init: RequestInit,
    retryOn401 = true,
    fetchFn: typeof fetch = this.fetchFn,
  ): Promise<Response> {
    const start = this.generation;
    const token = await this.accessToken();
    const headers = {
      ...(init.headers as Record<string, string>),
      authorization: `Bearer ${token}`,
    };
    this.checkGeneration(start);
    const res = await fetchFn(url, { ...init, headers });
    this.checkGeneration(start);
    if (res.status === 401 && retryOn401) {
      await this.renewAccessToken(token);
      this.checkGeneration(start);
      return this.driveFetch(url, init, false, fetchFn);
    }
    return res;
  }

  protected async json<T>(url: string, init: RequestInit): Promise<T> {
    const res = await this.driveFetch(url, init);
    if (!res.ok)
      throw await DriveError.fromResponse(res, `Drive ${init.method ?? "GET"}`);
    return (await res.json()) as T;
  }
}
