import { accountScope, hasLiveSession } from "./accountSubject";
import { notifyKnowledgeChanged } from "./knowledgeChanges";
// Tiny daemon API client.
// - Bearer token from localStorage "savi.token" on every fetch.
// - Audio elements cannot send headers, so audioUrl() appends ?token= as the
//   documented fallback; fetch() requests use the Authorization header.
// - fetch + storage are injectable for tests (vitest runs in node).

import type {
  AiChatMessage,
  ChatSessionDetail,
  ChatSessionSummary,
  TranscribeResponse,
  AiChatResponse,
  GlossResponse,
  AnnotatedResponse,
  DictResponse,
  DriveStatus,
  EpisodesResponse,
  FlagPayload,
  FlagResponse,
  HeardPayload,
  HeardResponse,
  HeardTextPayload,
  HeardTextResponse,
  MarkKnownPayload,
  MarkKnownResponse,
  RecapOptions,
  RecapResponse,
  ReviewDirection,
  ReviewOverviewResponse,
  ReviewRatePayload,
  ReviewRateResponse,
  ReviewSessionResponse,
  SelectTakesPayload,
  SelectTakesResponse,
  PlaybackPositionRow,
  SettingRow,
  SettingsResponse,
  Sidecar,
  SynthesisReport,
  TakesResponse,
  TranslateResponse,
  WordsBuckets,
  WordsProficiency,
  WordsReport,
  DistributionResponse,
  EventBatchPayload,
  PosterResponse,
  PushResponse,
  WordListQuery,
  WordListResponse,
  EpisodeSubtitlesPayload,
  MediaMovieDetail,
  ShowSearchResponse,
  ShowSeasonResponse,
  ShowSimulationDetail,
  SimulateMediaRequest,
  SimulationsResponse,
  UserApiKey,
  UserApiKeysResponse,
} from "./types";
import type { EngagementReport } from "./localDays";

// Default storage keys (the cloud client's). Every ApiClient instance MUST get
// its own `storagePrefix` — two instances sharing keys silently clobber each
// other's baseUrl/token (the cloud JWT overwrote the daemon's LAN token).
export const BASE_URL_KEY = "savi.baseUrl";
export const TOKEN_KEY = "savi.token";

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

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

class MemoryKeyValueStore implements KeyValueStore {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function defaultStorage(): KeyValueStore {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // Some WebKit privacy modes throw on localStorage access.
  }
  return new MemoryKeyValueStore();
}

function defaultOriginFallback(): string {
  return typeof window !== "undefined"
    ? window.location.origin
    : "http://localhost";
}

export interface ApiClientOptions {
  fetchFn?: typeof fetch;
  storage?: KeyValueStore;
  defaultOrigin?: string;
  /** Namespace for the persisted baseUrl/token keys (default `"savi."`). Give
   *  every additional instance its own prefix (e.g. `"savi.daemon."`) so two
   *  clients never share — and clobber — each other's stored config. */
  storagePrefix?: string;
}

export class ApiClient {
  private fetchFn: typeof fetch;
  private readonly storage: KeyValueStore;
  private readonly defaultOrigin: string;
  private readonly baseUrlKey: string;
  private readonly tokenKey: string;
  private readonly mediaTokenKey: string;
  // Account identity stays in memory. Local playback uses the LAN token.
  // Queued, account-bound writes must fail if identity verification fails.
  private accountToken: string | null = null;
  private readonly studyReads = new Map<
    string,
    {
      until: number;
      request: Promise<unknown>;
    }
  >();

  private studyRead<T>(
    parts: unknown[],
    load: () => Promise<T>,
    valid: (value: T) => boolean,
  ): Promise<T> {
    const key = JSON.stringify([this.baseUrl, this.token, parts]);
    // Full episode transcripts remain in the dedicated reading cache.
    if (key.length > 24000) return load();
    const cached = this.studyReads.get(key);
    if (cached && cached.until > Date.now())
      return cached.request as Promise<T>;
    const drop = () => {
      if (this.studyReads.get(key)?.request === request)
        this.studyReads.delete(key);
    };
    const request: Promise<T> = load()
      .then((result) => {
        if (!valid(result)) drop();
        return result;
      })
      .catch((error) => {
        drop();
        throw error;
      });
    this.studyReads.set(key, { until: Date.now() + 30 * 60_000, request });
    if (this.studyReads.size > 96)
      this.studyReads.delete(this.studyReads.keys().next().value!);
    return request;
  }

  private settingsGeneration = 0;
  private settingsWrites = new Map<string, Set<Promise<void>>>();
  private settingsScope = "";
  private settingsPending: Promise<SettingsResponse> | null = null;
  private settingsCached: { value: SettingsResponse; until: number } | null =
    null;
  private settingsFailure: {
    error: unknown;
    until: number;
    retryAt: number;
  } | null = null;
  private settingsFailures = 0;
  private settingsCallers = new Map<string, number>();
  private settingsCounters = {
    requests: 0,
    shared: 0,
    cached: 0,
    suppressed: 0,
  };

  /**
   * Aggregate diagnostics only: no settings values, account IDs or credentials.
   */
  getSettingsDiagnostics() {
    return {
      ...this.settingsCounters,
      callers: Object.fromEntries(this.settingsCallers),
    };
  }
  private invalidateSettings() {
    this.settingsGeneration++;
    this.settingsPending = null;
    this.settingsCached = null;
    this.settingsFailure = null;
    this.settingsFailures = 0;
  }
  private settingsIdentity() {
    return JSON.stringify([this.baseUrl, accountScope(this.token)]);
  }

  constructor(options: ApiClientOptions = {}) {
    // Wrap instead of referencing fetch directly: an unbound window.fetch
    // throws "Illegal invocation" in browsers.
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.storage = options.storage ?? defaultStorage();
    this.defaultOrigin = options.defaultOrigin ?? defaultOriginFallback();
    const prefix = options.storagePrefix ?? "savi.";
    this.baseUrlKey = `${prefix}baseUrl`;
    this.tokenKey = `${prefix}token`;
    this.mediaTokenKey = `${prefix}mediaToken`;
  }

  get baseUrl(): string {
    const stored = this.storage.getItem(this.baseUrlKey)?.trim();
    return (stored || this.defaultOrigin).replace(/\/+$/, "");
  }

  /** True once a base URL has been explicitly configured (stored), as opposed
   *  to falling back to the page origin. Views use this to tell "backend not
   *  wired up on this host" apart from "backend down". */
  get hasBaseUrl(): boolean {
    return Boolean(this.storage.getItem(this.baseUrlKey)?.trim());
  }

  setBaseUrl(url: string): void {
    const v = url.trim().replace(/\/+$/, "");
    const changed =
      (v || this.defaultOrigin.replace(/\/+$/, "")) !== this.baseUrl;
    if (changed) {
      this.studyReads.clear();
      this.invalidateSettings();
    }
    if (v) this.storage.setItem(this.baseUrlKey, v);
    else this.storage.removeItem(this.baseUrlKey);
  }

  get token(): string | null {
    return this.storage.getItem(this.tokenKey);
  }

  setToken(token: string): void {
    const v = token.trim();
    const accountChanged = accountScope(this.token) !== accountScope(v);
    const changed = (v || null) !== this.token;
    if (changed) {
      this.studyReads.clear();
      this.invalidateSettings();
    }
    if (v) this.storage.setItem(this.tokenKey, v);
    else this.storage.removeItem(this.tokenKey);
    if (accountChanged) notifyKnowledgeChanged();
  }

  /** Token for media (`?token=`) URLs when it must differ from the bearer.
   *  The daemon accepts ONLY its LAN token in a query string (a JWT there
   *  would leak into logs/history), so once the desktop switches the bearer
   *  to the account JWT it parks the LAN token here for `<audio>` srcs.
   *  Falls back to `token` when unset (single-credential setups). */
  get mediaToken(): string | null {
    return this.storage.getItem(this.mediaTokenKey) ?? this.token;
  }

  setMediaToken(token: string): void {
    const v = token.trim();
    if (v) this.storage.setItem(this.mediaTokenKey, v);
    else this.storage.removeItem(this.mediaTokenKey);
  }

  // The bearer may still be a local capability after switching accounts.
  usesAccount(token?: string | null): boolean {
    return !!token && token === this.accountToken && hasLiveSession(token);
  }

  /** Optional account identity sent separately from the bearer capability. */
  setAccountToken(token: string): void {
    const v = token.trim();
    this.accountToken = v || null;
  }

  /** Swap the underlying fetch after construction. The desktop host injects a
   *  Tauri HTTP-plugin fetch (Rust-side requests) so cloud + daemon calls from
   *  the webview bypass CORS; the default is the browser's fetch. */
  setFetchFn(fn: typeof fetch): void {
    if (this.fetchFn !== fn) this.invalidateSettings();
    this.fetchFn = fn;
  }

  /**
   * One raw request through THIS client's transport, for callers that need the
   * `Response` rather than parsed JSON — byte ranges of media, in practice.
   *
   * Going through the client is not a stylistic preference. The daemon serves
   * NO `Access-Control-*` headers, so the webview's own `fetch` cannot read a
   * response from it at all: cross-origin, and the browser rejects the 206
   * before the caller sees a byte. The desktop host injects a Tauri HTTP
   * fetch, which issues the request from Rust and is not bound by that rule —
   * which is precisely why every other daemon call in the app works. A caller
   * that reaches for the global `fetch` silently loses local episodes while
   * Drive ones keep working, and reports it as whatever error it invents for
   * "no metadata".
   */
  fetchRaw(url: string, init?: RequestInit): Promise<Response> {
    return this.fetchFn(url, init);
  }

  private headers(
    withJsonBody: boolean,
    accountBearer?: string,
  ): Record<string, string> {
    const h: Record<string, string> = {};
    if (withJsonBody) h["content-type"] = "application/json";
    // A LAN bearer would allow the daemon to accept an anonymous write
    // if the session expired after the queue checked it.
    if (accountBearer !== undefined) {
      h.authorization = `Bearer ${accountBearer}`;
      return h;
    }
    const token = this.token;
    if (token) h["authorization"] = `Bearer ${token}`;
    if (this.accountToken) h["x-savi-account"] = this.accountToken;
    return h;
  }

  /** One request path for GET/POST/DELETE, with granular errors: a network
   *  failure (host unreachable) becomes `ApiError(0)`; an HTTP error carries
   *  the status + host. Both include the URL so the caller knows WHICH backend.
   */
  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    opts: {
      keepalive?: boolean;
      accountBearer?: string;
      signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    const url = this.baseUrl + path;
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method,
        signal: opts.signal,
        headers: this.headers(body !== undefined, opts.accountBearer),
        body: body === undefined ? undefined : JSON.stringify(body),
        // Only set when asked: lets a write made from pagehide/freeze outlive
        // the page. Left off otherwise so no other request changes behaviour.
        ...(opts.keepalive ? { keepalive: true } : {}),
      });
    } catch {
      // fetch only rejects on a network-level failure — a 4xx/5xx still
      // resolves with res.ok === false (handled below).
      throw new ApiError(0, `could not reach ${hostOf(url)}`, url);
    }
    if (!res.ok) {
      // Both backends answer errors as `{"error": "..."}`, and that sentence
      // is the only thing that says WHY. Discarding it left the UI showing
      // bare statuses — "HTTP 404 from localhost:4030/…/takes/select" instead
      // of "episode has no take store", which is the difference between a
      // mystery and a diagnosis. Best-effort: a non-JSON or empty body just
      // falls back to the status line.
      let detail = "";
      let component: string | undefined;
      let code: string | undefined;
      try {
        const body = (await res.json()) as {
          error?: unknown;
          component?: unknown;
          code?: unknown;
        };
        if (typeof body?.error === "string" && body.error.trim()) {
          detail = body.error;
        }
        // The server's own component/code, when it sent them (CLAUDE.md →
        // Errors). Carried through so a cloud failure reaches the UI as
        // `cloud.ai/ai_chain_failed` rather than as "HTTP 502".
        if (typeof body?.component === "string" && body.component.trim())
          component = body.component;
        if (typeof body?.code === "string" && body.code.trim())
          code = body.code;
      } catch {
        /* not JSON; the status alone will have to do */
      }
      const retry = res.headers.get("retry-after");
      const retryAfterMs =
        retry === null
          ? undefined
          : /^\d+(\.\d+)?$/.test(retry)
            ? Number(retry) * 1000
            : Math.max(0, Date.parse(retry) - Date.now());
      // Colon, not a dash: house style is that no message anywhere in the
      // repo contains an em dash (CLAUDE.md → Errors), and this is one of the
      // two places a message is ASSEMBLED rather than written out.
      const where = `${hostOf(url)}${path}`;
      throw new ApiError(
        res.status,
        `HTTP ${res.status} from ${where}${detail === "" ? "" : `: ${detail}`}`,
        url,
        detail === "" ? undefined : detail,
        component,
        code,
        Number.isFinite(retryAfterMs) ? retryAfterMs : undefined,
      );
    }
    const value = (await res.json()) as T;
    if (path === "/v2/settings" && res.headers?.get("x-savi-offline") === "1") {
      return { ...value, offline: true };
    }
    if (
      method !== "GET" &&
      (path === "/v2/words/mark-known" ||
        /\/v2\/review\/[^/]+\/rate$/.test(path) ||
        path === "/v2/events/flag" ||
        (path === "/v2/events" &&
          Boolean(
            (body as EventBatchPayload)?.actions?.length ||
            (body as { reviews?: unknown[] })?.reviews?.length,
          )))
    )
      notifyKnowledgeChanged();
    return value;
  }

  async getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
    return this.request<T>("GET", path, undefined, { signal });
  }

  async postJson<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>("POST", path, body);
  }

  async deleteJson<T>(path: string): Promise<T> {
    return this.request<T>("DELETE", path);
  }

  /** Media src: token rides as ?token= because <audio> cannot set headers. */
  private tokenizedUrl(base: string): string {
    const token = this.mediaToken;
    return token ? `${base}?token=${encodeURIComponent(token)}` : base;
  }

  /** Audio element src for the episode audio. */
  audioUrl(episodeId: string): string {
    return this.tokenizedUrl(
      `${this.baseUrl}/v2/episodes/${encodeURIComponent(episodeId)}/audio`,
    );
  }

  /** Audio element src for the recap reel (404s until built via buildRecap). */
  recapAudioUrl(episodeId: string): string {
    const id = encodeURIComponent(episodeId);
    return this.tokenizedUrl(`${this.baseUrl}/v2/episodes/${id}/recap/audio`);
  }

  /** Audio element src for previewing a single take in the takes dashboard. */
  takeAudioUrl(episodeId: string, takeId: string): string {
    return this.tokenizedUrl(
      `${this.baseUrl}/v2/episodes/${encodeURIComponent(episodeId)}/takes/` +
        `${encodeURIComponent(takeId)}/audio`,
    );
  }

  // ── Typed endpoints ────────────────────────────────────────────────────

  getEpisodes(selection?: {
    id?: string;
    captureId?: string;
  }): Promise<EpisodesResponse> {
    const params = new URLSearchParams();
    if (selection?.id) params.set("id", selection.id);
    if (selection?.captureId) params.set("captureId", selection.captureId);
    return this.getJson<EpisodesResponse>(
      "/v2/episodes" + (params.size ? "?" + params : ""),
    );
  }

  recentRecordings(lang: string, limit: number, after?: string) {
    const query = new URLSearchParams({ lang, limit: String(limit) });
    if (after) query.set("after", after);
    return this.getJson<EpisodesResponse & { next: string | null }>(
      "/v2/library/recent-episodes?" + query,
    );
  }

  getSidecar(episodeId: string, original = false): Promise<Sidecar> {
    return this.getJson<Sidecar>(
      `/v2/episodes/${encodeURIComponent(episodeId)}` +
        (original ? "?original=1" : ""),
    );
  }

  getSynthesis(episodeId: string): Promise<SynthesisReport> {
    return this.getJson<SynthesisReport>(
      `/v2/episodes/${encodeURIComponent(episodeId)}/synthesis`,
    );
  }

  /** Tokenized lines with furigana + per-word bucket (404/400 → no analyzer
   * for the language; the player falls back to plain text). */
  getAnnotated(episodeId: string): Promise<AnnotatedResponse> {
    return this.getJson<AnnotatedResponse>(
      `/v2/episodes/${encodeURIComponent(episodeId)}/annotated`,
    );
  }

  /** JP→EN dictionary lookup for tap-to-define (`entries` empty if no match
   * or no dictionary for the language). */
  getDict(lang: string, term: string): Promise<DictResponse> {
    return this.studyRead(
      ["dictionary", lang, term],
      () =>
        this.getJson<DictResponse>(
          `/v2/dict/${encodeURIComponent(lang)}/${encodeURIComponent(term)}`,
        ),
      (result) => !!result?.entries?.length,
    );
  }

  // Trust must not switch owners underneath in-flight playback writes.
  private playbackWrites = new Set<Promise<unknown>>();

  private trackPlayback<T>(write: Promise<T>): Promise<T> {
    this.playbackWrites.add(write);
    return write.finally(() => this.playbackWrites.delete(write));
  }

  async waitForPlaybackWrites(): Promise<void> {
    await Promise.allSettled(this.playbackWrites);
  }

  postHeard(
    payload: HeardPayload,
    accountBearer?: string,
  ): Promise<HeardResponse> {
    return this.trackPlayback(
      this.request<HeardResponse>("POST", "/v2/events/heard", payload, {
        accountBearer,
      }),
    );
  }

  /** Cloud playback exposure by line TEXT (Drive-sourced episodes on web/phone,
   *  where there's no daemon to tokenize from a sidecar). */
  postHeardText(payload: HeardTextPayload): Promise<HeardTextResponse> {
    const { requireReceipt, ...body } = payload;
    return this.postJson<HeardTextResponse>(
      requireReceipt ? "/v2/events/heard-once" : "/v2/events/heard",
      body,
    );
  }

  postFlag(
    payload: FlagPayload,
    accountBearer?: string,
  ): Promise<FlagResponse> {
    return this.trackPlayback(
      this.request<FlagResponse>("POST", "/v2/events/flag", payload, {
        accountBearer,
      }),
    );
  }

  /** Shared event ingest for engagement sessions and confirmed word actions.
   * Replaying the same UUID never stores a duplicate event. */
  postEvents(batch: EventBatchPayload): Promise<PushResponse> {
    return this.postJson<PushResponse>("/v2/events", batch);
  }

  /** Lexical coverage by frequency band. 501 for a language with no shipped
   *  frequency list — render that as "not available here", not an error. */
  wordsDistribution(
    lang: string,
    gainsFromMs: number[] = [],
  ): Promise<DistributionResponse> {
    // The cutoffs are LOCAL midnights, computed by the caller. The server does
    // no calendar arithmetic — same contract as `/v2/stats/engagement` — so
    // "today" has to be measured on the side that knows the timezone.
    const q =
      gainsFromMs.length > 0 ? `?gainsFrom=${gainsFromMs.join(",")}` : "";
    return this.getJson<DistributionResponse>(
      `/v2/words/${encodeURIComponent(lang)}/distribution${q}`,
    );
  }

  /** Delete every LOCAL artifact of an episode — deliverable, sidecar, recap
   *  and the whole take store.
   *
   *  Irreversible, and not a cloud delete: a Drive-synced copy survives and
   *  the episode keeps appearing from there. Answers 409 while a capture is
   *  open for it, which callers should show rather than swallow — retrying
   *  after the capture finishes is the fix. */
  /** Delete every LOCAL artifact of an episode.
   *
   *  `force` because this is the USER asking for the episode to be gone. The
   *  daemon otherwise protects a multi-take store — the takes are not in the
   *  cloud, so the sync loop reclaiming space must never discard them — but a
   *  deliberate delete means exactly that. */
  deleteEpisode(id: string): Promise<{ ok: boolean; deleted: string[] }> {
    return this.deleteJson<{ ok: boolean; deleted: string[] }>(
      `/v2/episodes/${encodeURIComponent(id)}?force=true`,
    );
  }

  /** One page of the browsable word list. Search/sort/filter and paging are
   *  all server-side — the alternative is shipping the whole vocabulary on
   *  every visit, and a client holding 20 of 5,000 rows can't order them. */
  wordsList(lang: string, opts: WordListQuery = {}): Promise<WordListResponse> {
    const q = new URLSearchParams();
    if (opts.q) q.set("q", opts.q);
    if (opts.bucket) q.set("bucket", opts.bucket);
    if (opts.sort) q.set("sort", opts.sort);
    q.set("limit", String(opts.limit ?? 20));
    q.set("offset", String(opts.offset ?? 0));
    return this.getJson<WordListResponse>(
      `/v2/words/${encodeURIComponent(lang)}/list?${q.toString()}`,
    );
  }

  /** Cached show artwork. Answers 501 when the deployment has no TMDB token,
   *  which callers should treat as "no artwork" rather than an error — the
   *  generated tile is a complete fallback. */
  showPoster(showKey: string, title: string): Promise<PosterResponse> {
    const q = new URLSearchParams({ showKey, title });
    return this.getJson<PosterResponse>(`/v2/posters?${q.toString()}`);
  }

  /** Engaged time in UTC buckets. Deliberately takes UTC instants and returns
   *  no date strings — the caller cuts local days with `foldToLocalDays`,
   *  which is the only layer that knows the viewer's real IANA timezone. */
  engagementStats(params: {
    lang?: string;
    fromMs: number;
    toMs: number;
    bucketMs?: number;
  }): Promise<EngagementReport> {
    const q = new URLSearchParams({
      fromMs: String(params.fromMs),
      toMs: String(params.toMs),
    });
    if (params.lang) q.set("lang", params.lang);
    if (params.bucketMs !== undefined)
      q.set("bucketMs", String(params.bucketMs));
    return this.getJson<EngagementReport>(
      `/v2/stats/engagement?${q.toString()}`,
    );
  }

  markKnown(payload: MarkKnownPayload): Promise<MarkKnownResponse> {
    return this.postJson<MarkKnownResponse>("/v2/words/mark-known", payload);
  }

  // ── Media selector (SV-30, widened to films SV-48) ─────────────────────

  /** TMDB search for the simulation picker, over either media type. 501
   *  when the deployment has no TMDB token — render as "not configured
   *  here", not an error. */
  mediaSearch(
    query: string,
    mediaType: "tv" | "movie",
  ): Promise<ShowSearchResponse> {
    const q = new URLSearchParams({ q: query, type: mediaType });
    return this.getJson<ShowSearchResponse>(`/v2/media/search?${q.toString()}`);
  }

  /** Show detail (genres, rating) + one season's episodes with runtimes. */
  mediaSeason(
    tmdbId: number,
    seasonNumber: number,
  ): Promise<ShowSeasonResponse> {
    return this.getJson<ShowSeasonResponse>(
      `/v2/media/tv/${tmdbId}/season/${seasonNumber}`,
    );
  }

  /** A film's full detail — the movie counterpart to `mediaSeason`. TMDB's
   *  movie search carries neither runtime nor genre names, so this round
   *  trip always precedes a simulation. */
  movieDetail(tmdbId: number): Promise<MediaMovieDetail> {
    return this.getJson<MediaMovieDetail>(`/v2/media/movie/${tmdbId}`);
  }

  /** Fetch + process ONE episode's (or a film's) subtitles from
   *  OpenSubtitles under the user's own keys. The staged pipeline's
   *  progress unit; callers branch on 404 (no subtitles → upload), 412 (no
   *  key → settings) and 429 (quota) BEFORE falling back to describeError.
   *  `seasonNumber`/`episodeNumber` are required for `"tv"` and must be
   *  omitted for `"movie"` — a film's payload always reports
   *  `episodeNumber: 1`. */
  fetchMediaSubtitles(body: {
    lang: string;
    mediaType: "tv" | "movie";
    tmdbId: number;
    seasonNumber?: number;
    episodeNumber?: number;
  }): Promise<EpisodeSubtitlesPayload> {
    return this.postJson<EpisodeSubtitlesPayload>("/v2/media/subtitles", body);
  }

  /** The upload fallback: same payload shape from a user-supplied SRT/VTT.
   *  With tmdbId + seasonNumber the file is also cached server-side under its
   *  episode identity, so re-runs fetch it instead of re-prompting (episodes
   *  only — there is no per-user cache keyed on a film's identity yet). */
  parseSubtitles(body: {
    lang: string;
    episodeNumber: number;
    fileName?: string;
    content: string;
    tmdbId?: number;
    seasonNumber?: number;
  }): Promise<EpisodeSubtitlesPayload> {
    return this.postJson<EpisodeSubtitlesPayload>(
      "/v2/media/parse-subtitles",
      body,
    );
  }

  /** The staged pipeline's final compute call — runs the FSRS simulation,
   *  persists (replace-on-rerun), answers the full detail. */
  simulateMedia(body: SimulateMediaRequest): Promise<ShowSimulationDetail> {
    return this.postJson<ShowSimulationDetail>("/v2/media/simulate", body);
  }

  /** The watchlist: summaries for one language, newest first. */
  listSimulations(lang: string): Promise<SimulationsResponse> {
    const q = new URLSearchParams({ lang });
    return this.getJson<SimulationsResponse>(
      `/v2/media/simulations?${q.toString()}`,
    );
  }

  /** Full detail incl. the gained-lemma distribution (fetched on expand). */
  getSimulation(id: string): Promise<ShowSimulationDetail> {
    return this.getJson<ShowSimulationDetail>(
      `/v2/media/simulations/${encodeURIComponent(id)}`,
    );
  }

  deleteSimulation(id: string): Promise<{ ok: boolean }> {
    return this.deleteJson<{ ok: boolean }>(
      `/v2/media/simulations/${encodeURIComponent(id)}`,
    );
  }

  /** The user's own third-party API keys (OpenSubtitles), oldest first. */
  listApiKeys(provider?: string): Promise<UserApiKeysResponse> {
    const q = provider
      ? `?${new URLSearchParams({ provider }).toString()}`
      : "";
    return this.getJson<UserApiKeysResponse>(`/v2/api-keys${q}`);
  }

  /** Store one of the user's own third-party keys. `model` applies only to
   *  the LLM providers (SV-10) and 400s for `opensubtitles`; a deployment with
   *  no sealing secret answers 501 for an LLM provider rather than storing a
   *  billing credential in the clear. */
  /** Run a chat completion through the cloud's provider chain. The client
   *  holds no key (hard constraint #4); the user's OWN stored keys, if any,
   *  are spent ahead of savi's. Non-streaming — nothing in this codebase
   *  streams — so callers render progressively across CALLS, not tokens.
   *
   *  `501` = no AI configured on this deployment; `502` = every provider
   *  failed. */
  aiChat(body: {
    messages: AiChatMessage[];
    maxTokens?: number;
    profile?: "fast" | "quality";
    /** What this call is for ("planner", "orchestrator"). Never sent to a
     *  provider — echoed back in a failure so the error says which call died.
     */
    label?: string;
    /** Per-provider model for this call — the scene's own choice. */
    model?: Record<string, string>;
  }): Promise<AiChatResponse> {
    return this.postJson<AiChatResponse>("/v2/ai/chat", body);
  }

  /** Save (or replace) a scene's HEAD — its metadata and brief. Metadata
   *  lands in Postgres; the brief goes to object storage. `501` when the
   *  deployment has no object store — scenes are still playable, just not
   *  saved. Turns are appended separately; see `appendChatTurn`. */
  saveChatSession(body: Record<string, unknown>): Promise<ChatSessionSummary> {
    return this.postJson<ChatSessionSummary>("/v2/chat/sessions", body);
  }

  /** Append one turn to a saved scene (SV-10).
   *
   *  Constant-size whatever the scene's length, where re-sending the whole
   *  transcript every turn grew with it. Idempotent on `seq`: re-posting a
   *  turn replaces it. */
  appendChatTurn(
    id: string,
    body: Record<string, unknown>,
  ): Promise<ChatSessionSummary> {
    return this.postJson<ChatSessionSummary>(
      `/v2/chat/sessions/${encodeURIComponent(id)}/turns`,
      body,
    );
  }

  /** The resume list — metadata only, newest first. */
  listChatSessions(lang?: string): Promise<{ sessions: ChatSessionSummary[] }> {
    const q = lang ? `?${new URLSearchParams({ lang }).toString()}` : "";
    return this.getJson<{ sessions: ChatSessionSummary[] }>(
      `/v2/chat/sessions${q}`,
    );
  }

  /** One scene with its transcript, for reopening it. */
  getChatSession(id: string): Promise<ChatSessionDetail> {
    return this.getJson<ChatSessionDetail>(
      `/v2/chat/sessions/${encodeURIComponent(id)}`,
    );
  }

  /** Remove a scene AND its transcript. */
  deleteChatSession(id: string): Promise<{ ok: boolean }> {
    return this.deleteJson<{ ok: boolean }>(
      `/v2/chat/sessions/${encodeURIComponent(id)}`,
    );
  }

  /** Fold this user+language's Level-2 projection now, so the first gloss of
   *  a scene (or a video) does not pay ~20s for a cold fold. Fire and forget;
   *  a failure only means the first call is slow. */
  warmWords(lang: string): Promise<{ ok: boolean }> {
    return this.postJson<{ ok: boolean }>(
      `/v2/words/${encodeURIComponent(lang)}/warm`,
      {},
    );
  }

  /** Transcribe a push-to-talk clip (SV-10).
   *
   *  Posts the `MediaRecorder` Blob as a RAW body rather than as multipart:
   *  the client has exactly one blob, and `request()` JSON-stringifies
   *  everything, so this takes its own path. `501` = no speech provider on
   *  this deployment, and the composer stays on typing.
   *
   *  An empty `text` is a real answer — a clip with no speech in it — not an
   *  error. */
  async transcribe(audio: Blob, lang?: string): Promise<TranscribeResponse> {
    const q = lang ? `?${new URLSearchParams({ lang }).toString()}` : "";
    const res = await this.fetchRaw(`${this.baseUrl}/v2/ai/transcribe${q}`, {
      method: "POST",
      headers: {
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        "content-type": audio.type || "audio/webm",
      },
      body: audio,
    });
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body.error) message = body.error;
      } catch {
        // A non-JSON error body is not worth a second failure mode.
      }
      throw new ApiError(
        res.status,
        message,
        "/v2/ai/transcribe",
        message.startsWith("HTTP ") ? undefined : message,
      );
    }
    return (await res.json()) as TranscribeResponse;
  }

  /** The per-line glossing decision (SV-40): lemmatize a line server-side,
   *  decide each word against what this learner knows, and translate the
   *  survivors — one round trip per line.
   *
   *  SV-10 leans on it for three things at once: the labels, the unknown-word
   *  ratio that drives difficulty steering, and which target lemmas actually
   *  surfaced (`lemma` resolves a conjugation the client could not). */
  gloss(body: {
    lang: string;
    glossLang: string;
    line: string;
    /** Absent: the server segments the line (languages without spaces). */
    words?: string[];
  }): Promise<GlossResponse> {
    return this.postJson<GlossResponse>("/v2/gloss", body);
  }

  addApiKey(body: {
    provider: string;
    key: string;
    label?: string;
    model?: string;
  }): Promise<UserApiKey> {
    return this.postJson<UserApiKey>("/v2/api-keys", body);
  }

  deleteApiKey(id: string): Promise<{ ok: boolean }> {
    return this.deleteJson<{ ok: boolean }>(
      `/v2/api-keys/${encodeURIComponent(id)}`,
    );
  }

  /** Durably set an episode's language (daemon: sidecar + capture metadata,
   *  so take-rebuilds keep it). Used to tag null-lang captures. */
  setEpisodeLang(
    episodeId: string,
    lang: string,
  ): Promise<{ ok: boolean; lang: string }> {
    return this.postJson<{ ok: boolean; lang: string }>(
      `/v2/episodes/${encodeURIComponent(episodeId)}/lang`,
      { lang },
    );
  }

  wordsReport(lang: string): Promise<WordsReport> {
    return this.getJson<WordsReport>(
      `/v2/words/${encodeURIComponent(lang)}/report`,
    );
  }

  /** Known-inclusive per-lemma bucket map — gloss a word iff its lemma is not
   *  `known` here (SV-13). `wordsReport` omits Known, so it can't answer this.
   */
  wordsBuckets(lang: string): Promise<WordsBuckets> {
    return this.getJson<WordsBuckets>(
      `/v2/words/${encodeURIComponent(lang)}/buckets`,
    );
  }

  // ── Reviewer (SV-20, cloud) ─────────────────────────────────────────────

  /** Assemble an urgency-ranked review session. Scheduling is recomputed from
   *  the event streams on every call — nothing is stored server-side. */
  getReviewSession(
    lang: string,
    size: number,
    mode: ReviewDirection,
  ): Promise<ReviewSessionResponse> {
    const l = encodeURIComponent(lang);
    return this.getJson<ReviewSessionResponse>(
      `/v2/review/${l}/session?size=${size}&mode=${mode}`,
    );
  }

  /** Backlog size + urgency histogram (the SV-22 Review-page glance). */
  /** `reviewedSinceMs` is the instant the learner's day began — the CLIENT
   *  computes it, because only it knows the viewer's timezone. Omitting it
   *  leaves `reviewedSince` absent from the response. */
  getReviewOverview(
    lang: string,
    mode?: ReviewDirection,
    reviewedSinceMs?: number,
  ): Promise<ReviewOverviewResponse> {
    const params = new URLSearchParams();
    if (mode) params.set("mode", mode);
    if (reviewedSinceMs !== undefined)
      params.set("reviewedSinceMs", String(reviewedSinceMs));
    const query = params.size > 0 ? `?${params}` : "";
    return this.getJson<ReviewOverviewResponse>(
      `/v2/review/${encodeURIComponent(lang)}/overview${query}`,
    );
  }

  /** Per-lemma proficiency [0,1] — the glossing-decision signal. */
  wordsProficiency(lang: string): Promise<WordsProficiency> {
    return this.getJson<WordsProficiency>(
      `/v2/words/${encodeURIComponent(lang)}/proficiency`,
    );
  }

  /** Post one reviewer rating: the ReviewEvent + its paired review-context
   *  encounter, in one idempotent /v2/events batch (client UUIDs). */
  async postEpisodeGrade({
    itemId,
    actionId,
    rating,
  }: {
    itemId: string;
    actionId: string;
    rating: string;
  }) {
    await this.request(
      "PUT",
      "/v2/watch-review/" + encodeURIComponent(itemId),
      {
        actionId,
        rating,
      },
    );
  }

  postReviewRate(payload: ReviewRatePayload): Promise<ReviewRateResponse> {
    return this.postJson<ReviewRateResponse>("/v2/events", {
      encounters: [payload.encounter],
      reviews: [payload.review],
    });
  }

  // ── AI proxy (cloud, SV-16) ──────────────────────────────────────────────

  /** Translate `text` into `targetLang` (e.g. "en") via the cloud AI proxy —
   *  DeepL first, LLM fallback. `sourceLang` is optional (auto-detected).
   *  `context` (e.g. the full sentence) influences the translation but is not
   *  itself translated — it powers a context-aware single-word gloss
   *  (SV-12/13). The cloud holds every key; clients hold none.
   */
  translate(
    text: string,
    targetLang: string,
    sourceLang?: string,
    context?: string,
    mode?: "sentence",
  ): Promise<TranslateResponse> {
    return this.studyRead(
      ["translation", text, targetLang, sourceLang, context, mode],
      () =>
        this.postJson<TranslateResponse>("/v2/ai/translate", {
          text,
          targetLang,
          ...(sourceLang ? { sourceLang } : {}),
          ...(context ? { context } : {}),
          ...(mode ? { mode } : {}),
        }),
      (result) => !!result?.text?.trim(),
    );
  }

  // ── Settings (cloud, LWW) ────────────────────────────────────────────────

  settingsRetryDelay(): number {
    return Math.max(0, (this.settingsFailure?.until ?? 0) - Date.now());
  }

  /** A user retry or restored connection can resolve a transport error.
   * Keep HTTP cooldowns, including Retry-After and authentication failures. */
  retrySettingsConnection(): void {
    if (this.settingsCached?.value.offline) this.settingsCached = null;
    const error = this.settingsFailure?.error;
    if (error instanceof ApiError && error.status === 0)
      this.settingsFailure = null;
  }

  /** All mutable per-user settings, keyed by name (e.g. `audioSync`).
   *  A user retry can bypass local backoff or wait out a server Retry-After.
   */
  getSettings(
    reason = "unspecified",
    options: { retry?: "immediate" | "wait"; fresh?: boolean } = {},
  ): Promise<SettingsResponse> {
    // Call sites supply static module names, never account/content values.
    const caller =
      /^[a-zA-Z]{1,40}$/.test(reason) &&
      (this.settingsCallers.has(reason) || this.settingsCallers.size < 24)
        ? reason
        : "other";
    this.settingsCallers.set(
      caller,
      (this.settingsCallers.get(caller) ?? 0) + 1,
    );
    const scope = this.settingsIdentity();
    if (scope !== this.settingsScope) {
      this.invalidateSettings();
      this.settingsScope = scope;
    }
    const writes = this.settingsWrites.get(scope);
    if (writes?.size)
      return Promise.allSettled([...writes]).then(() => {
        if (scope !== this.settingsIdentity())
          throw new Error("Account changed while loading settings");
        return this.getSettings(reason, options);
      });
    const generation = this.settingsGeneration;
    const current = () =>
      generation === this.settingsGeneration &&
      scope === this.settingsIdentity();
    const copy = (value: SettingsResponse) => {
      if (!current())
        throw new Error("Settings request superseded or account changed");
      return JSON.parse(JSON.stringify(value)) as SettingsResponse;
    };
    // Writes invalidate cached reads, but are not a load failure for consumers.
    // Rejoin the current request only within the same account/backend scope.
    const recoverSuperseded = (error: unknown): Promise<SettingsResponse> => {
      if (
        scope === this.settingsIdentity() &&
        generation !== this.settingsGeneration
      )
        return this.getSettings(reason, options);
      throw error;
    };
    if (this.settingsPending) {
      this.settingsCounters.shared++;
      return this.settingsPending.then(copy).catch(recoverSuperseded);
    }
    if (
      !options.fresh &&
      this.settingsCached &&
      this.settingsCached.until > Date.now()
    ) {
      this.settingsCounters.cached++;
      return Promise.resolve(copy(this.settingsCached.value));
    }
    const failure = this.settingsFailure;
    if (failure) {
      const retryAt = options.retry ? failure.retryAt : failure.until;
      const delay = retryAt - Date.now();
      if (delay > 0) {
        if (
          options.retry === "wait" &&
          failure.error instanceof ApiError &&
          failure.error.retryAfterMs !== undefined
        ) {
          return new Promise<void>((resolve) => {
            setTimeout(resolve, Math.min(delay, 2_147_483_647));
          }).then(() => {
            if (!current()) {
              throw new Error("Settings request superseded or account changed");
            }
            return this.getSettings(reason, { retry: "immediate" });
          });
        }
        this.settingsCounters.suppressed++;
        return Promise.reject(failure.error);
      }
    }
    this.settingsCounters.requests++;
    const pending = this.getJson<SettingsResponse>("/v2/settings")
      .then((value) => {
        if (!current())
          throw new Error("Settings request superseded or account changed");
        if (
          !value?.settings ||
          typeof value.settings !== "object" ||
          Array.isArray(value.settings)
        )
          throw new Error("Invalid settings response");
        this.settingsCached = { value, until: Date.now() + 5_000 };
        this.settingsFailure = null;
        this.settingsFailures = 0;
        return value;
      })
      .catch((error) => {
        if (current()) {
          const delay =
            Math.min(
              30_000,
              5_000 * 2 ** Math.min(this.settingsFailures++, 3),
            ) *
            (1 + Math.random() * 0.2);
          const now = Date.now();
          const unauthorized =
            error instanceof ApiError && error.status === 401;
          const retryAfter =
            error instanceof ApiError ? (error.retryAfterMs ?? 0) : 0;
          const retryAt = now + Math.max(retryAfter, unauthorized ? 30_000 : 0);
          const until = Math.max(retryAt, now + (unauthorized ? 0 : delay));
          this.settingsFailure = { error, until, retryAt };
        }
        throw error;
      })
      .finally(() => {
        if (this.settingsPending === pending) this.settingsPending = null;
      });
    this.settingsPending = pending;
    return pending.then(copy).catch(recoverSuperseded);
  }

  /** Last-write-wins upsert; returns the WINNING row (a lost race converges
   *  without a re-fetch). `updatedAtMs` is the client clock (the tiebreaker).
   */
  async putSetting(
    key: string,
    value: unknown,
    updatedAtMs: number,
  ): Promise<SettingRow> {
    this.invalidateSettings();
    const scope = this.settingsIdentity();
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writes = this.settingsWrites.get(scope) ?? new Set<Promise<void>>();
    writes.add(barrier);
    this.settingsWrites.set(scope, writes);
    try {
      const row = await this.request<SettingRow>(
        "PUT",
        `/v2/settings/${encodeURIComponent(key)}`,
        { value, updatedAtMs },
      );
      if (scope !== this.settingsIdentity())
        throw new Error("Account changed while saving settings");
      return row;
    } finally {
      if (scope === this.settingsIdentity()) this.invalidateSettings();
      writes.delete(barrier);
      if (!writes.size) this.settingsWrites.delete(scope);
      release();
    }
  }

  // ── Playback positions (cloud, LWW) ──────────────────────────────────────

  /** Where the user left an episode, or `null` when nothing is stored. Takes
   *  the SHA-256 hex of the episode's durable identity (`playbackKeyHash`) —
   *  never the identity itself. A 404 means the route isn't deployed and is
   *  thrown like any other failure, never mistaken for "nothing saved". */
  getPlaybackPosition(keyHash: string): Promise<PlaybackPositionRow | null> {
    return this.getJson<PlaybackPositionRow | null>(
      `/v2/playback-positions/${keyHash}`,
    );
  }

  /** Last-write-wins upsert; returns the WINNING row. `keepalive` lets the
   *  write outlive the page (the pagehide/freeze flush). */
  putPlaybackPosition(
    keyHash: string,
    row: PlaybackPositionRow,
    opts: { keepalive?: boolean } = {},
  ): Promise<PlaybackPositionRow> {
    return this.request<PlaybackPositionRow>(
      "PUT",
      `/v2/playback-positions/${keyHash}`,
      row,
      opts,
    );
  }

  // ── Google Drive token broker (audio sync) ───────────────────────────────

  /** Begin connecting Drive: returns the Google consent URL to open in the
   *  system browser (Google blocks OAuth inside embedded webviews). */
  startDriveOauth(): Promise<{ authUrl: string }> {
    return this.postJson<{ authUrl: string }>("/v2/drive/oauth/start", {});
  }

  /** Finalize a pending link after the user approves the shown account. */
  confirmDrive(): Promise<{ ok: boolean; googleEmail: string | null }> {
    return this.postJson<{ ok: boolean; googleEmail: string | null }>(
      "/v2/drive/confirm",
      {},
    );
  }

  /** Connection state: not-connected / pending-confirmation / connected. */
  getDriveStatus(): Promise<DriveStatus> {
    return this.getJson<DriveStatus>("/v2/drive/status");
  }

  /** Mint a short-lived Drive access token. 404 not connected; 409 pending
   *  confirmation; 410 revoked-at-Google (reconnect). */
  getDriveToken(): Promise<{ accessToken: string; expiresAtMs: number }> {
    return this.getJson<{ accessToken: string; expiresAtMs: number }>(
      "/v2/drive/token",
    );
  }

  /** Disconnect: revoke at Google + forget the refresh token. Also the way to
   *  reject a pending link whose account the user doesn't recognize. */
  disconnectDrive(): Promise<{ ok: boolean }> {
    return this.deleteJson<{ ok: boolean }>("/v2/drive");
  }

  /** Build (or rebuild) the episode recap reel. 400 = no recap-worthy words. */
  buildRecap(
    episodeId: string,
    options: RecapOptions = {},
  ): Promise<RecapResponse> {
    return this.postJson<RecapResponse>(
      `/v2/episodes/${encodeURIComponent(episodeId)}/recap`,
      options,
    );
  }

  // ── Takes ───────────────────────────────────────────────────────────────

  /** List an episode's captures (takes) with coverage + enabled state. */
  getTakes(episodeId: string): Promise<TakesResponse> {
    return this.getJson<TakesResponse>(
      `/v2/episodes/${encodeURIComponent(episodeId)}/takes`,
    );
  }

  /** Apply a selection (reorder + enable/disable) and rebuild. 400 if it
   * would leave no enabled take. */
  selectTakes(
    episodeId: string,
    payload: SelectTakesPayload,
  ): Promise<SelectTakesResponse> {
    return this.postJson<SelectTakesResponse>(
      `/v2/episodes/${encodeURIComponent(episodeId)}/takes/select`,
      payload,
    );
  }

  /** Delete a take and rebuild. 400 if it's the only (or last enabled) take. */
  deleteTake(episodeId: string, takeId: string): Promise<SelectTakesResponse> {
    const id = encodeURIComponent(episodeId);
    const take = encodeURIComponent(takeId);
    return this.deleteJson<SelectTakesResponse>(
      `/v2/episodes/${id}/takes/${take}`,
    );
  }

  /** Write a Drive-synced episode back onto local disk (the inverse of the
   *  audio-sync delete) — used when disconnecting Drive so the library
   *  survives. Audio/recap ride as base64 in the JSON body. */
  restoreEpisode(
    episodeId: string,
    body: {
      sidecarJson: string;
      audioBase64: string;
      recapBase64?: string;
      subtitlesBase64?: string;
    },
  ): Promise<{ ok: boolean; episodeId: string; restoredSubtitles?: boolean }> {
    return this.postJson<{
      ok: boolean;
      episodeId: string;
      restoredSubtitles?: boolean;
    }>(`/v2/episodes/${encodeURIComponent(episodeId)}/restore`, body);
  }
}
