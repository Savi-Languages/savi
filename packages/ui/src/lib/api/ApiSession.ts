import { accountScope, hasLiveSession } from "../accountSubject";
import { notifyKnowledgeChanged } from "../knowledgeChanges";
import type { SettingRow, SettingsResponse, EventBatchPayload } from "../types";
import {
  type KeyValueStore,
  type ApiClientOptions,
  defaultStorage,
  defaultOriginFallback,
} from "./storage";
import { ApiError, hostOf } from "./errors";

export abstract class ApiSession {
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

  protected studyRead<T>(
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
    if (changed) notifyKnowledgeChanged();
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
  protected async request<T>(
    method: string,
    path: string,
    body?: unknown,
    opts: {
      keepalive?: boolean;
      accountBearer?: string;
      signal?: AbortSignal;
      fresh?: boolean;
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
        ...(opts.fresh ? { cache: "no-store" as const } : {}),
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
    if (opts.fresh && res.headers?.get("x-savi-offline") === "1")
      throw new ApiError(0, "Reconnect to check your account.", url);
    const value = (await res.json()) as T;
    if (
      (path === "/v2/settings" || path.startsWith("/v2/stats/engagement?")) &&
      res.headers?.get("x-savi-offline") === "1"
    ) {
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
    options: {
      retry?: "immediate" | "wait";
      fresh?: boolean | "after-pending";
    } = {},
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
      // A write decision cannot rely on a read started before the decision.
      // Concurrent waiters can all share the next request in the same scope.
      if (options.fresh === "after-pending") {
        const readAgain = () => {
          if (scope !== this.settingsIdentity())
            throw new Error("Settings request superseded or account changed");
          return this.getSettings(reason, { ...options, fresh: true });
        };
        return this.settingsPending.then(readAgain, readAgain);
      }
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
    expectedVersion?: number,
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
      // A legacy server may ignore unknown JSON fields. A separate route
      // ensures it cannot perform an unconditional write by accident.
      const path = "/v2/settings/" + encodeURIComponent(key);
      const row = await this.request<SettingRow>(
        "PUT",
        expectedVersion === undefined ? path : path + "/if-version",
        { value, updatedAtMs, expectedVersion },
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
}
