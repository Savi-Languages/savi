import type {
  AnnotatedResponse,
  DriveStatus,
  EpisodesResponse,
  FlagPayload,
  FlagResponse,
  HeardPayload,
  HeardResponse,
  HeardTextPayload,
  HeardTextResponse,
  RecapOptions,
  RecapResponse,
  SelectTakesPayload,
  SelectTakesResponse,
  PlaybackPositionRow,
  Sidecar,
  SynthesisReport,
  TakesResponse,
  EventBatchPayload,
  PosterResponse,
  PushResponse,
  EpisodeSubtitlesPayload,
  MediaMovieDetail,
  ShowSearchResponse,
  ShowSeasonResponse,
  ShowSimulationDetail,
  SimulateMediaRequest,
  SimulationsResponse,
} from "./types";
import { StudyClient } from "./api/StudyClient";
export { type KeyValueStore, type ApiClientOptions } from "./api/storage";
export { ApiError, hostOf, describeError } from "./api/errors";

// Default storage keys (the cloud client's). Every ApiClient instance MUST get
// its own `storagePrefix` — two instances sharing keys silently clobber each
// other's baseUrl/token (the cloud JWT overwrote the daemon's LAN token).
export const BASE_URL_KEY = "savi.baseUrl";
export const TOKEN_KEY = "savi.token";

export class ApiClient extends StudyClient {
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

  getSidecar(
    episodeId: string,
    original = false,
    captureId?: string | null,
  ): Promise<Sidecar> {
    return this.getJson<Sidecar>(
      `/v2/episodes/${encodeURIComponent(episodeId)}` +
        (original
          ? "?original=1"
          : captureId
            ? "?capture=" + encodeURIComponent(captureId)
            : ""),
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

  /** Cached show artwork. Answers 501 when the deployment has no TMDB token,
   *  which callers should treat as "no artwork" rather than an error — the
   *  generated tile is a complete fallback. */
  showPoster(showKey: string, title: string): Promise<PosterResponse> {
    const q = new URLSearchParams({ showKey, title });
    return this.getJson<PosterResponse>(`/v2/posters?${q.toString()}`);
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
