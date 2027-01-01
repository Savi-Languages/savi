import type {
  AiChatMessage,
  ChatSessionDetail,
  ChatSessionSummary,
  TranscribeResponse,
  AiChatResponse,
  GlossResponse,
  DictResponse,
  MarkKnownPayload,
  MarkKnownResponse,
  ReviewDirection,
  ReviewOverviewResponse,
  ReviewRatePayload,
  ReviewRateResponse,
  ReviewSessionResponse,
  TranslateResponse,
  WordsBuckets,
  WordsProficiency,
  WordsReport,
  DistributionResponse,
  WordListQuery,
  WordListResponse,
  UserApiKey,
  UserApiKeysResponse,
} from "../types";
import type { EngagementReport } from "../localDays";
import { ApiSession } from "./ApiSession";
import { ApiError } from "./errors";

export abstract class StudyClient extends ApiSession {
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

  /** One page of the browsable word list. Search/sort/filter and paging are
   *  all server-side — the alternative is shipping the whole vocabulary on
   *  every visit, and a client holding 20 of 5,000 rows can't order them. */
  wordsList(
    lang: string,
    opts: WordListQuery = {},
    fresh = false,
  ): Promise<WordListResponse> {
    const q = new URLSearchParams();
    if (opts.q) q.set("q", opts.q);
    if (opts.bucket) q.set("bucket", opts.bucket);
    if (opts.sort) q.set("sort", opts.sort);
    q.set("limit", String(opts.limit ?? 20));
    q.set("offset", String(opts.offset ?? 0));
    return this.request<WordListResponse>(
      "GET",
      `/v2/words/${encodeURIComponent(lang)}/list?${q.toString()}`,
      undefined,
      { fresh },
    );
  }

  /** Engaged time in UTC buckets. Deliberately takes UTC instants and returns
   *  no date strings — the caller cuts local days with `foldToLocalDays`,
   *  which is the only layer that knows the viewer's real IANA timezone. */
  engagementStats(params: {
    lang?: string;
    includeReading?: boolean;
    fromMs: number;
    toMs: number;
    bucketMs?: number;
    signal?: AbortSignal;
  }): Promise<EngagementReport> {
    const q = new URLSearchParams({
      fromMs: String(params.fromMs),
      toMs: String(params.toMs),
    });
    if (params.lang) q.set("lang", params.lang);
    if (params.bucketMs !== undefined)
      q.set("bucketMs", String(params.bucketMs));
    if (params.includeReading) q.set("includeReading", "true");
    return this.getJson<EngagementReport>(
      `/v2/stats/engagement?${q.toString()}`,
      params.signal,
    );
  }

  markKnown(payload: MarkKnownPayload): Promise<MarkKnownResponse> {
    return this.postJson<MarkKnownResponse>("/v2/words/mark-known", payload);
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
  wordsBuckets(lang: string, review = false): Promise<WordsBuckets> {
    return this.request<WordsBuckets>(
      "GET",
      `/v2/words/${encodeURIComponent(lang)}/buckets` +
        (review ? "?review=true" : ""),
      undefined,
      { fresh: review },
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
    history,
  }: import("../queue/events").QueuePayloadMap["episodeGrade"]) {
    await this.request(
      "PUT",
      "/v2/watch-review/" + encodeURIComponent(itemId),
      {
        actionId,
        rating,
        history,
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
}
