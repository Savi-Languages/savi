// Tiny daemon API client.
// - Bearer token from localStorage "savi.token" on every fetch.
// - Audio elements cannot send headers, so audioUrl() appends ?token= as the
//   documented fallback; fetch() requests use the Authorization header.
// - fetch + storage are injectable for tests (vitest runs in node).

import type {
  AnnotatedResponse,
  DictResponse,
  EpisodesResponse,
  FlagPayload,
  FlagResponse,
  HeardPayload,
  HeardResponse,
  MarkKnownPayload,
  MarkKnownResponse,
  RecapOptions,
  RecapResponse,
  SelectTakesPayload,
  SelectTakesResponse,
  Sidecar,
  SynthesisReport,
  TakesResponse,
  WordsReport,
} from "./types";

export const BASE_URL_KEY = "savi.baseUrl";
export const TOKEN_KEY = "savi.token";

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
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
  return typeof window !== "undefined" ? window.location.origin : "http://localhost";
}

export interface ApiClientOptions {
  fetchFn?: typeof fetch;
  storage?: KeyValueStore;
  defaultOrigin?: string;
}

export class ApiClient {
  private readonly fetchFn: typeof fetch;
  private readonly storage: KeyValueStore;
  private readonly defaultOrigin: string;

  constructor(options: ApiClientOptions = {}) {
    // Wrap instead of referencing fetch directly: an unbound window.fetch
    // throws "Illegal invocation" in browsers.
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.storage = options.storage ?? defaultStorage();
    this.defaultOrigin = options.defaultOrigin ?? defaultOriginFallback();
  }

  get baseUrl(): string {
    const stored = this.storage.getItem(BASE_URL_KEY)?.trim();
    return (stored || this.defaultOrigin).replace(/\/+$/, "");
  }

  setBaseUrl(url: string): void {
    const v = url.trim();
    if (v) this.storage.setItem(BASE_URL_KEY, v);
    else this.storage.removeItem(BASE_URL_KEY);
  }

  get token(): string | null {
    return this.storage.getItem(TOKEN_KEY);
  }

  setToken(token: string): void {
    const v = token.trim();
    if (v) this.storage.setItem(TOKEN_KEY, v);
    else this.storage.removeItem(TOKEN_KEY);
  }

  private headers(withJsonBody: boolean): Record<string, string> {
    const h: Record<string, string> = {};
    if (withJsonBody) h["content-type"] = "application/json";
    const token = this.token;
    if (token) h["authorization"] = `Bearer ${token}`;
    return h;
  }

  private async parse<T>(res: Response): Promise<T> {
    if (!res.ok) throw new ApiError(res.status, `Request failed: HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  async getJson<T>(path: string): Promise<T> {
    const res = await this.fetchFn(this.baseUrl + path, { headers: this.headers(false) });
    return this.parse<T>(res);
  }

  async postJson<T>(path: string, body: unknown): Promise<T> {
    const res = await this.fetchFn(this.baseUrl + path, {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify(body),
    });
    return this.parse<T>(res);
  }

  async deleteJson<T>(path: string): Promise<T> {
    const res = await this.fetchFn(this.baseUrl + path, {
      method: "DELETE",
      headers: this.headers(false),
    });
    return this.parse<T>(res);
  }

  /** Media src: token rides as ?token= because <audio> cannot set headers. */
  private tokenizedUrl(base: string): string {
    const token = this.token;
    return token ? `${base}?token=${encodeURIComponent(token)}` : base;
  }

  /** Audio element src for the episode audio. */
  audioUrl(episodeId: string): string {
    return this.tokenizedUrl(`${this.baseUrl}/api/episodes/${encodeURIComponent(episodeId)}/audio`);
  }

  /** Audio element src for the recap reel (404s until built via buildRecap). */
  recapAudioUrl(episodeId: string): string {
    return this.tokenizedUrl(
      `${this.baseUrl}/api/episodes/${encodeURIComponent(episodeId)}/recap/audio`,
    );
  }

  /** Audio element src for previewing a single take in the takes dashboard. */
  takeAudioUrl(episodeId: string, takeId: string): string {
    return this.tokenizedUrl(
      `${this.baseUrl}/api/episodes/${encodeURIComponent(episodeId)}/takes/` +
        `${encodeURIComponent(takeId)}/audio`,
    );
  }

  // ── Typed endpoints ────────────────────────────────────────────────────

  getEpisodes(): Promise<EpisodesResponse> {
    return this.getJson<EpisodesResponse>("/api/episodes");
  }

  getSidecar(episodeId: string): Promise<Sidecar> {
    return this.getJson<Sidecar>(`/api/episodes/${encodeURIComponent(episodeId)}`);
  }

  getSynthesis(episodeId: string): Promise<SynthesisReport> {
    return this.getJson<SynthesisReport>(
      `/api/episodes/${encodeURIComponent(episodeId)}/synthesis`,
    );
  }

  /** Tokenized lines with furigana + per-word bucket (404/400 → no analyzer
   * for the language; the player falls back to plain text). */
  getAnnotated(episodeId: string): Promise<AnnotatedResponse> {
    return this.getJson<AnnotatedResponse>(
      `/api/episodes/${encodeURIComponent(episodeId)}/annotated`,
    );
  }

  /** JP→EN dictionary lookup for tap-to-define (`entries` empty if no match
   * or no dictionary for the language). */
  getDict(lang: string, term: string): Promise<DictResponse> {
    return this.getJson<DictResponse>(
      `/api/dict/${encodeURIComponent(lang)}/${encodeURIComponent(term)}`,
    );
  }

  postHeard(payload: HeardPayload): Promise<HeardResponse> {
    return this.postJson<HeardResponse>("/api/events/heard", payload);
  }

  postFlag(payload: FlagPayload): Promise<FlagResponse> {
    return this.postJson<FlagResponse>("/api/events/flag", payload);
  }

  markKnown(payload: MarkKnownPayload): Promise<MarkKnownResponse> {
    return this.postJson<MarkKnownResponse>("/api/words/mark-known", payload);
  }

  wordsReport(lang: string): Promise<WordsReport> {
    return this.getJson<WordsReport>(`/api/words/${encodeURIComponent(lang)}/report`);
  }

  /** Build (or rebuild) the episode recap reel. 400 = no recap-worthy words. */
  buildRecap(episodeId: string, options: RecapOptions = {}): Promise<RecapResponse> {
    return this.postJson<RecapResponse>(
      `/api/episodes/${encodeURIComponent(episodeId)}/recap`,
      options,
    );
  }

  // ── Takes ───────────────────────────────────────────────────────────────

  /** List an episode's captures (takes) with coverage + enabled state. */
  getTakes(episodeId: string): Promise<TakesResponse> {
    return this.getJson<TakesResponse>(`/api/episodes/${encodeURIComponent(episodeId)}/takes`);
  }

  /** Apply a selection (reorder + enable/disable) and rebuild. 400 if it
   * would leave no enabled take. */
  selectTakes(episodeId: string, payload: SelectTakesPayload): Promise<SelectTakesResponse> {
    return this.postJson<SelectTakesResponse>(
      `/api/episodes/${encodeURIComponent(episodeId)}/takes/select`,
      payload,
    );
  }

  /** Delete a take and rebuild. 400 if it's the only (or last enabled) take. */
  deleteTake(episodeId: string, takeId: string): Promise<SelectTakesResponse> {
    return this.deleteJson<SelectTakesResponse>(
      `/api/episodes/${encodeURIComponent(episodeId)}/takes/${encodeURIComponent(takeId)}`,
    );
  }
}
