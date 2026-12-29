// Message protocol for savi capture, kept entirely separate from
// asbplayer's senders so upstream message handling is untouched.
//
// Senders:
//   'savi-video'                content script → background (start/stop,
//                               playback-state segment cuts, dict, gloss, …)
//   'savi-popup'                popup → background (state/start/stop)
//   'savi-extension-to-video'   background → content script
//
// (SV-18 removed the offscreen-document senders: audio is recorded by the
// daemon's own system tap now, so no tab-capture recorder exists.)

import { SegmentMeta } from './lookup/segmenter';
import { CaptureFinishInfo, SaviDictEntry, SaviKanjiFull, SaviKanjiInfo, SaviToken } from './capture/daemon-client';
import { SaviCaptureAudio } from './capture/capture-session';

// ── content script → background ─────────────────────────────────────────

// Note: no segment metadata travels with start. The first segment is cut
// by the content script only AFTER the recorder is confirmed live, so its
// media-time stamp can't go stale during the start round trip (daemon
// calls + getUserMedia can take a second or more while the video plays).
export interface SaviStartCaptureMessage {
    readonly command: 'savi-start-capture';
    readonly episodeId: string;
    // Series name (e.g. "Dark"); absent for films / unrecognized pages.
    readonly show?: string;
    // The show's STABLE platform id ("netflix:80209013"), when the site
    // exposes one. Display names are localized and can change with the
    // profile language; the library groups episodes by this instead, falling
    // back to the name where absent.
    readonly showId?: string;
    // Episode label (e.g. "S1:E3 Secrets") or, when no show is known, the
    // best available page title. Omitted when an embedded player exposes only
    // a generic site label, so an existing real title is not overwritten.
    readonly title?: string;
    readonly lang?: string;
    readonly subtitles: string;
    readonly subtitleFormat: 'srt' | 'vtt';
    readonly src: string;
    // True only when the user explicitly started this capture. On the
    // auto-start that fires every time subtitles load (i.e. every reload), this
    // is false, so the background suppresses the "enable audio recording"
    // permission prompt instead of nagging on each reload.
    readonly manuallyRequested: boolean;
}

export interface SaviStopCaptureMessage {
    readonly command: 'savi-stop-capture';
    readonly episodeId?: string;
    readonly generation?: string;
}

export interface SaviStartCaptureResponse {
    readonly started: boolean;
    readonly captureId?: string;
    readonly generation?: string;
    /** The daemon's audio report (SV-18): whether ITS tap is recording for
     *  this session. `legacy` means an old daemon that ignored the field. */
    readonly audio?: SaviCaptureAudio;
    readonly errorCode?: 'not-configured' | 'already-capturing' | 'daemon-unreachable' | 'other';
    readonly errorMessage?: string;
}

// Acknowledges that finishing STARTED. The finish result itself (daemon
// stitch + condense can take minutes for a full episode) is delivered via
// SaviCaptureEndedMessage so it never depends on a service-worker-bound
// response channel staying alive.
export interface SaviStopCaptureResponse {
    readonly alreadyStopped?: boolean;
    readonly stopped: boolean;
    readonly errorMessage?: string;
}

// Playback-state segment cuts (SV-18): the content script samples the video's
// media time/rate at each play/pause/seek/rate event and forwards the ops; the
// background attaches the session's captureId + a persisted monotonic seq and
// relays to the daemon, which slices its own tap recording accordingly. Ops
// are low-frequency, so waking a sleeping service worker per batch is fine.
export interface SaviPlaybackStateMessage {
    readonly command: 'savi-playback-state';
    /** Monotonic within generation, unchanged across sendMessage retries. */
    readonly batchId?: number;
    /** Fresh boundaries sampled after the daemon reported a stale sequence. */
    readonly sequenceRecovery?: true;
    readonly generation?: string;
    readonly episodeId?: string;
    readonly ops: SaviSegmentOp[];
}

export interface SaviPlaybackStateResponse {
    readonly staleSeq?: boolean;
    /** Cursor repaired; caller must send fresh boundaries at the live playhead. */
    readonly sequenceResynced?: boolean;
    /** No record or matching expiry remains; stop locally without restarting. */
    readonly ownerAbsent?: boolean;
    readonly notOwner?: boolean;
    readonly ok: boolean;
    /** The daemon's current audio state for the session ('recording' | 'idle'
     *  | 'off'), when known. */
    readonly audio?: string;
    /** Whether this session ASKED to record. `audio: 'off'` with this true
     *  means the daemon is discarding every segment op while the user believes
     *  it is recording — the failure that used to be entirely silent. */
    readonly audioRequested?: boolean;
    /** The daemon no longer knows this session (orphan-sweep auto-finish or a
     *  daemon restart) — bookkeeping was cleared; the capture should restart. */
    readonly sessionGone?: boolean;
    /** The segmentId the recorder actually has open, `null` when nothing is.
     *
     *  `undefined` means the daemon predates this field (< 0.44.4) — infer
     *  nothing from it. Without this the client cannot tell that a segment it
     *  keeps re-asserting was closed underneath it (the daemon's liveness
     *  timeout, or a refused re-open of an already-closed segment), so nothing
     *  is recorded again until the next pause or seek — which while watching
     *  can be many minutes away. */
    readonly openSegment?: string | null;
}

// ── popup → background ──────────────────────────────────────────────────

export interface SaviCaptureStateMessage {
    readonly command: 'savi-capture-state';
}

export interface SaviRequestStartMessage {
    readonly command: 'savi-request-start';
    readonly tabId: number;
}

export interface SaviCaptureState {
    readonly active: boolean;
    readonly episodeId?: string;
    readonly title?: string;
    readonly tabId?: number;
}

// ── content script → background (hover dictionary) ──────────────────────
// Daemon access goes through the background because MV3 blocks cross-origin
// fetches from content scripts (the daemon serves no CORS headers).

export interface SaviTokenizeMessage {
    readonly command: 'savi-tokenize';
    readonly lang: string;
    readonly text: string;
}

// AI context-aware segmentation of one line (resolves でも-conjunction vs で+も,
// は-topic vs 葉, …). A superset of tokenize: tokens still concatenate back to the
// line; AI chunks carry gloss/grammar. ai:false = rule-based fallback.
export interface SaviSegmentLineMessage {
    readonly command: 'savi-segment-line';
    readonly lang: string;
    readonly text: string;
    readonly prevLines?: string[];
    readonly nextLines?: string[];
    readonly episodeId?: string;
}

/** Why an AI-backed section has nothing to show. The panel used to render one
 *  generic "provider busy" line for all of these, which is actively misleading:
 *  `noAccount` is by far the most common and has nothing to do with providers
 *  (it cost real debugging time chasing rate limits that were never involved).
 *  The account states come from the DAEMON when it was reachable (it saw the
 *  credentials; its word is authoritative) and are guessed locally only when
 *  it wasn't.
 *  - `noAccount`  no account credential at all — the extension is signed out.
 *                 Named for what we KNOW: there is no identity to send.
 *  - `accountMismatch`    the extension is signed into a REAL account that
 *                 isn't the one this computer's app pinned as owner. The fix
 *                 is specific: sign into the same account.
 *  - `accountUnverified`  the identity was sent but the daemon couldn't verify
 *                 it — expired token, or the desktop app hasn't provisioned
 *                 trust since it started. "Sign into the same account" would
 *                 be wrong advice, hence the separate name.
 *  - `disabled`   the AI setting is off — a deliberate choice, not a failure.
 *  - `noDaemon`   the daemon isn't configured or isn't reachable.
 *  - `provider`   a verified identity was relayed and the cloud gave nothing back. */
export type SaviAiUnavailable =
    | 'noAccount'
    | 'accountMismatch'
    | 'accountUnverified'
    | 'disabled'
    | 'noDaemon'
    | 'provider';

export interface SaviSegmentLineResponse {
    readonly ai: boolean;
    readonly tokens: SaviToken[];
    readonly unavailable?: SaviAiUnavailable;
}

// Professor-style in-context explanation of ONE word — the tap panel's "in this
// sentence" teaching note. null = no provider / every provider failed.
export interface SaviExplainWordMessage {
    readonly command: 'savi-explain-word';
    readonly lang: string;
    readonly term: string;
    readonly reading?: string;
    /** Start of the selected spelling in the original subtitle text. */
    readonly offsetUtf16?: number;
    readonly text: string;
    readonly prevLines?: string[];
    readonly nextLines?: string[];
    readonly episodeId?: string;
}

export interface SaviExplainWordResponse {
    readonly explanation: string | null;
    readonly unavailable?: SaviAiUnavailable;
}

// Full per-kanji breakdown (readings, RTK keyword/components/stories, examples)
// for the tap panel's rich kanji section.
export interface SaviKanjiMessage {
    readonly command: 'savi-kanji';
    readonly lang: string;
    readonly term: string;
}

export interface SaviKanjiResponse {
    readonly kanji: SaviKanjiFull[];
}

export interface SaviTokenizeResponse {
    readonly rawTokens?: SaviToken[];
    readonly tokens: SaviToken[];
}

export interface SaviDictMessage {
    readonly command: 'savi-dict';
    readonly lang: string;
    readonly term: string;
}

export interface SaviDictResponse {
    readonly entries: SaviDictEntry[];
    readonly kanji: SaviKanjiInfo[];
}

// Mine the hovered line+word into an Anki card. The daemon owns the episode
// audio + per-line timings, so it clips the line and writes the note; the
// content script only supplies what it can see (the line + the token).
export interface SaviMineLineMessage {
    readonly command: 'savi-mine-line';
    readonly episodeId: string;
    readonly lineText: string;
    // The inflected surface under the cursor (bolded in the card sentence).
    readonly surface?: string;
    // The headword to define (lemma when the analyzer supplied one, else surface).
    readonly term: string;
    readonly reading?: string;
    readonly deck?: string;
    // JPEG of the current video frame (base64, no data: prefix) for the card.
    readonly imageBase64?: string;
}

export interface SaviMineLineResponse {
    readonly ok: boolean;
    readonly noteId?: number;
    readonly hadAudio?: boolean;
    readonly hadImage?: boolean;
    readonly enriched?: boolean;
    readonly errorMessage?: string;
}

// Upload the episode's FULL subtitle track (every cue — the player loads the
// whole file up front, not as you watch). The daemon summarizes it once into a
// whole-episode gist that grounds the card's scene-level context, so this works
// even when the user only hover-mines and never records. Sent once per episode.
export interface SaviEpisodeTranscriptMessage {
    readonly command: 'savi-episode-transcript';
    readonly episodeId: string;
    readonly subtitles: string;
    readonly subtitleFormat: 'srt' | 'vtt';
}

export interface SaviEpisodeTranscriptResponse {
    readonly ok: boolean;
}

// One displayed subtitle line → one watch-time exposure event (SV-18). Fired by
// the encounter reporter as each primary-track line starts showing; the
// background relays it to the daemon's POST /v2/events/watched, which tokenizes
// the raw text into Level-1 TokenEncounters. Fire-and-forget: a lost line loses
// only that line's exposure.
/** One glossed word + the label that was shown for it (SV-20: the daemon
 *  persists the label so the reviewer can key sense pairs off it). `gloss`
 *  may be empty when the label text wasn't captured (e.g. an old cache). */
export interface GlossedWordEntry {
    readonly word: string;
    readonly gloss: string;
    /** HOVER entries only: how long the revealed label was actually on screen
     *  (longest single continuous reveal, ms). Absent means no qualifying
     *  dwell is claimed — the user mined the word rather than looked it up.
     *  Level 2 reads a dwell past its threshold as a partial "Again". */
    readonly dwellMs?: number;
}

export interface SaviWatchedLineMessage {
    readonly command: 'savi-watched-line';
    readonly lang: string;
    readonly text: string;
    readonly episodeId: string;
    readonly lineStartMs: number;
    readonly occurredAtMs: number;
    /** Lowercased words displayed WITH an inline gloss label while the line
     *  showed (SV-12/13), each with the shown label (SV-20) — stored as
     *  `glossed` (passive aided exposure). Empty for CJK lines / glossing
     *  off / not settled. */
    readonly glossedWords: GlossedWordEntry[];
    /** Lowercased words whose gloss the user revealed on demand (hover)
     *  while the line showed, each with the revealed label — stored as
     *  `hover_glossed` (active lookup). The inline label wins when a word
     *  appears in both lists. */
    readonly hoverGlossedWords: GlossedWordEntry[];
}

/** One closed block of actively-engaged learning time (SV-21). Sent from the
 *  content script to the background, which forwards it to the daemon.
 *
 *  `kind` is the PROCESSING DEPTH axis and `source` the orthogonal METHOD
 *  axis, so the same episode legitimately reports both `watch` time (tab
 *  visible and focused) and `listen` time (playing while backgrounded). */
export interface SaviEngagementSessionMessage {
    readonly command: 'savi-engagement-session';
    /** Client-generated UUID — the daemon dedupes on it, so a retry after a
     *  dropped response can't double-credit. Never reuse one. */
    readonly id: string;
    readonly kind: 'flashcard' | 'watch' | 'relisten' | 'listen' | 'ambient';
    readonly lang: string;
    readonly source?: string;
    /** ACCRUED engaged ms, not the wall span. */
    readonly engagedMs: number;
    readonly startedAtMs: number;
    readonly endedAtMs: number;
    /** Device UTC offset in minutes EAST of UTC at capture time. Cannot be
     *  reconstructed later — without it, relocating re-buckets history. */
    readonly tzOffsetMin: number;
    /** SV-30 measured WPM: overlap-merged ms of the cues that played during
     *  this block + their raw whitespace tokens. Both or neither — the daemon
     *  drops a lone half. Absent when nothing was measured. */
    readonly speakingMs?: number;
    readonly spokenTokenCount?: number;
    /** The session's gloss environment ('bare' | 'glossed'); absent when
     *  unknown. */
    readonly glossMode?: 'bare' | 'glossed';
}

export interface SaviWatchedLineResponse {
    readonly ok: boolean;
    readonly reason?: 'not-configured' | 'unreachable' | 'rejected';
}

// Search OpenSubtitles.com for a subtitle in the target language and return its
// text (SV-8 fallback, used only when the streaming player has no target-language
// track). Runs in the background because MV3 blocks cross-origin fetches from
// content scripts; the API key is read from the roaming account settings
// (src/savi/cloud-settings.ts), never carried in the message.
export interface SaviOpenSubtitlesFetchMessage {
    readonly command: 'savi-opensubtitles-fetch';
    readonly query: string;
    /** Comma-separated ISO 639-1 codes, e.g. `es`. */
    readonly languages: string;
    readonly seasonNumber?: number;
    readonly episodeNumber?: number;
}

export interface SaviOpenSubtitlesFetchResponse {
    // ok:false covers "no key configured", "no result", and errors alike — the
    // fallback is best-effort, so the caller just moves on.
    readonly ok: boolean;
    readonly name?: string;
    readonly content?: string;
    readonly errorMessage?: string;
}

// SV-44: the same catalogue, driven BY HAND from the picker's online-subtitle
// dialog, for a video we could not identify ourselves (a local file, a site
// with no delegate).
//
// Split into search + download-by-id, unlike the automatic
// `savi-opensubtitles-fetch` above, because the two flows want different
// things. The automatic one takes the best result sight-unseen — it has to,
// there is nobody to ask. Here the user is watching, so they see the candidate
// list and pick; `errorMessage` is surfaced rather than swallowed, because a
// search the user ASKED for that quietly returns nothing is a bug report
// waiting to happen ("I clicked search and nothing happened").
export interface SaviOpenSubtitlesSearchMessage {
    readonly command: 'savi-opensubtitles-search';
    readonly query: string;
    /** Comma-separated ISO 639-1 codes. Empty searches every language. */
    readonly languages: string;
    readonly seasonNumber?: number;
    readonly episodeNumber?: number;
}

export interface SaviOpenSubtitlesSearchResult {
    readonly fileId: number;
    readonly fileName: string;
    readonly language?: string;
    readonly downloadCount?: number;
    /** The release the subtitle was timed against. Surfaced because
     *  OpenSubtitles' language tag is user-supplied and sometimes wrong — a
     *  French-tagged entry really did turn out to be Czech (SV-44). */
    readonly release?: string;
}

export interface SaviOpenSubtitlesSearchResponse {
    readonly ok: boolean;
    readonly results?: SaviOpenSubtitlesSearchResult[];
    readonly errorMessage?: string;
}

export interface SaviOpenSubtitlesDownloadMessage {
    readonly command: 'savi-opensubtitles-download';
    readonly fileId: number;
    readonly fileName: string;
}

export interface SaviOpenSubtitlesDownloadResponse {
    readonly ok: boolean;
    readonly name?: string;
    readonly content?: string;
    readonly errorMessage?: string;
}

// Fetch the freshest account-roaming settings (target language + OpenSubtitles
// key) from the cloud, refreshing the local cache. The content script asks the
// background because only it can reach the cloud (CORS / host permission). Used
// at auto-load time so a target language changed on another device (e.g. the
// desktop app) takes effect on the next video without reopening the extension.
// Falls back to the cache when the cloud is unreachable / signed out.
export interface SaviRoamingSettingsMessage {
    readonly command: 'savi-roaming-settings';
}

export interface SaviRoamingSettingsResponse {
    readonly targetLanguage: string;
    readonly nativeLanguage: string;
    readonly openSubtitlesApiKey: string;
    /** The account's site blacklist as of this refresh. The content script does
     *  not gate on it — the language gate reads `muted-sites.ts`, which the
     *  background has already mirrored — but returning it keeps the response a
     *  complete `SaviRoamingSettings` rather than one with a fabricated field. */
    readonly mutedSites: readonly string[];
}

// The site blacklist changed on this device — push it to the account so the
// decision follows the user rather than the browser profile it was made in.
// Deliberately carries NO payload: the background re-reads the local list
// itself, so two rapid mutes cannot race a stale array onto the cloud.
// Fire-and-forget, like the rest of the in-page writes — a failed push leaves
// the mute working locally, and the cloud catches up on the next change.
export interface SaviMutedSitesChangedMessage {
    readonly command: 'savi-muted-sites-changed';
}

// ── Glossing (SV-12 / SV-13) ────────────────────────────────────────────
// Translate ONE target-language word into the user's known language for the
// on-subtitle gloss label. The full line rides as `context` so the cloud's
// DeepL call is sentence-aware (banco → "bank" vs "bench"). Runs in the
// background because MV3 blocks cross-origin fetches (to the cloud) from
// content scripts; the account JWT is added there, never in the message.
/** SV-40: decide + label a whole subtitle line in one round trip
 *  (`POST /v2/gloss`). Replaces the old "fetch every known lemma once, then
 *  filter locally" design, which could not work: the known set is keyed by
 *  LEMMA and the content script only ever had SURFACES, so every conjugation
 *  missed the lookup and stayed labelled forever. */
export interface SaviGlossLineMessage {
    readonly command: 'savi-gloss-line';
    /** BCP-47 learning language the line is in, e.g. `es`. */
    readonly lang: string;
    /** Language to gloss INTO (the user's known language), e.g. `en`. */
    readonly glossLang: string;
    /** The full line — translation context, and what `words` are lemmatized in. */
    readonly line: string;
    /** Lowercased surfaces to decide, in display order. */
    readonly words: readonly string[];
}

/** One word's verdict. `skip` absent ⇒ render `gloss` above it.
 *  `no-analyzer` is a request-level verdict stamped on every word: savi has no
 *  analyzer for the requested language (unsupported, or a stale target). */
export interface SaviGlossDecision {
    readonly word: string;
    readonly lemma?: string;
    readonly skip?: 'known' | 'function-word' | 'untokenized' | 'no-analyzer';
    readonly proficiency?: number;
    readonly gloss?: string;
}

export interface SaviGlossLineResponse {
    /** Undefined when signed out / the cloud is unreachable / the deployment
     *  predates the endpoint — the caller then leaves the line unglossed
     *  rather than guessing, since guessing is what caused SV-40. */
    readonly words?: readonly SaviGlossDecision[];
    /** The threshold the server applied, for diagnostics. */
    readonly threshold?: number;
}

export interface SaviGlossTranslateMessage {
    readonly command: 'savi-gloss-translate';
    readonly word: string;
    /** BCP-47 target (learning) language, e.g. `es` — the source for translation. */
    readonly targetLang: string;
    /** Language to gloss INTO (the user's known language), e.g. `en`. */
    readonly glossLang: string;
    /** The whole subtitle line (± neighbours) — influences the translation, not translated itself. */
    readonly context?: string;
}

/** A whole subtitle translated into the learner's native language, separate from word glosses. */
export interface SaviSubtitleTranslateMessage {
    readonly command: 'savi-subtitle-translate';
    readonly text: string;
    readonly sourceLang: string;
    readonly targetLang: string;
    readonly context?: string;
}

export interface SaviGlossTranslateResponse {
    /** The gloss, or undefined when signed out / every provider failed. */
    readonly text?: string;
    /** "deepl" or "llm:<provider>", for diagnostics. */
    readonly provider?: string;
}

// Known-inclusive per-lemma buckets for the target language (SV-13). The content
// script uses it to gloss a word iff its lemma is not yet `known`. Empty map =
// signed out / unreachable → the caller falls back to glossing all content words.
export interface SaviWordBucketsMessage {
    readonly command: 'savi-word-buckets';
    readonly lang: string;
}

export interface SaviWordBucketsResponse {
    readonly buckets: Record<string, 'new' | 'word_box' | 'known'>;
}

// Trigger the cloud's Level-2 fold at video bind (SV-40 follow-up), so the
// first subtitle line doesn't pay for it. Fire-and-forget — the response
// carries nothing the content script uses, and MUST NOT feed any decision path.
export interface SaviWarmProjectionsMessage {
    readonly command: 'savi-warm-projections';
    readonly lang: string;
}

export interface SaviWarmProjectionsResponse {
    readonly ok?: boolean;
}

// Per-lemma proficiency [0,1] from the SV-20 review engine — the graded
// successor to buckets for the glossing decision: gloss a word iff its
// proficiency is below the user's threshold. `proficiency` undefined =
// signed out / unreachable → the caller falls back to buckets.
export interface SaviWordProficiencyMessage {
    readonly command: 'savi-word-proficiency';
    readonly lang: string;
}

export interface SaviWordProficiencyResponse {
    readonly proficiency?: Record<string, number>;
    /** The roaming `review.glossThreshold` setting (default 0.8). */
    readonly threshold: number;
}

// Capture a JPEG of the current video frame for a mined card. A content script
// can't call tabs.captureVisibleTab (background-only), so it asks the
// background for the full-tab data URL, then crops it locally to the video.
export interface SaviCaptureFrameMessage {
    readonly command: 'savi-capture-frame';
}

export interface SaviCaptureFrameResponse {
    readonly dataUrl?: string;
}

// The segment-cut wire ops, shared with the daemon's playback-state endpoint
// (crates/savi-daemon capture_audio::WireSegmentOp mirrors this exactly).
export type SaviSegmentOp =
    | { readonly op: 'segment-start'; readonly segment: SegmentMeta }
    | { readonly op: 'segment-end' };

// ── background → content script ─────────────────────────────────────────

/** Show a savi notice on the page. Sent to the TOP FRAME ONLY (`frameId: 0`) —
 *  a start request is broadcast to every frame, so broadcasting the notice too
 *  would stack one toast per frame. */
export interface SaviNotifyToVideoMessage {
    readonly command: 'savi-notify';
    readonly text: string;
}

export interface SaviCaptureEndedToVideoMessage {
    readonly command: 'savi-capture-ended';
    readonly generation?: string;
    readonly reason?: 'ownership-transferred';
    readonly src: string;
    readonly ok: boolean;
    readonly info?: CaptureFinishInfo;
    readonly failedSegments?: number;
    readonly errorMessage?: string;
    /** The daemon finished/forgot the session while it was still live here
     *  (orphan sweep after idle, daemon restart). The controller restarts the
     *  capture — the new take merges with whatever was already finished. */
    readonly expired?: boolean;
}

export interface SaviRequestStartToVideoMessage {
    readonly command: 'savi-request-start';
}

export interface SaviCommand<M> {
    readonly sender: 'savi-video' | 'savi-popup' | 'savi-extension-to-video';
    readonly message: M;
}

// Target attention features are independent of capture success and never delay it.
export interface SaviEpisodeTargetsMessage {
    command: 'savi-episode-targets';
    episodeId: string;
    title: string;
    show?: string;
    lang: string;
}
export interface SaviTargetFeedbackMessage {
    command: 'savi-target-feedback';
    account: string;
    actions: import('./watch-review/target-types').TargetFeedback[];
}

export interface SaviMineTargetsMessage {
    command: 'savi-mine-targets';
    account: string;
    mines: import('./watch-review/target-types').HeardTargetMine[];
}
