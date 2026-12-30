// Add translation labels above unfamiliar words in on-screen subtitles.
//
// asbplayer renders a savi subtitle line as one plain text node. We reuse the
// same ruby engine the furigana feature uses — each glossed word becomes
// `<ruby class="asb-gloss">word<rt>gloss</rt></ruby>` (ruby-position: over, see
// video.css) — by handing that HTML to the SubtitleController as the line's
// `richText`. Nothing here touches the DOM directly; the controller owns render.
//
// The gloss of each word comes from the cloud DeepL proxy WITH the whole line as
// context (banco → "bank" vs "bench"); SV-13 skips words the learner already
// knows (cloud /v2/words/{lang}/buckets). Both cloud calls go through the
// background — MV3 blocks cross-origin fetches from content scripts.
//
// Scope: space-delimited languages only (client-side tokenization; Japanese needs
// the daemon tokenizer and is served by the hover dictionary instead — the two
// are language-disjoint, so gloss ruby never collides with the JA hover path).

import type { SettingsProvider } from '@/lib/settings';
import { getCachedRoamingSettings } from '../cloud-settings';
import type { GlossedWordEntry } from '../messages';
import { GlossClient, type GlossRequestSkipReason } from './gloss/client';
import { buildGlossHtml, glossedEntriesFromHtml, glossedLemmasFromHtml } from './gloss/markup';
import { glossCandidates, isGlossableLanguage, segmentLine } from './gloss/segments';

export type { GlossDecision } from './gloss/decisions';
export { isReasonableGloss, labelsFrom, skipSummary } from './gloss/decisions';
export { buildGlossHtml, glossedEntriesFromHtml, glossedLemmasFromHtml } from './gloss/markup';
export type { GlossSegment } from './gloss/segments';
export {
    glossCandidates,
    glossableLemmas,
    isContentWord,
    isGlossableLanguage,
    segmentLine,
    startsUppercase,
} from './gloss/segments';

// Only the primary subtitle track is glossed — SV-8 auto-loads the target
// language as track 0; a secondary (e.g. English) track is left alone.
const PRIMARY_TRACK = 0;

/** What the SubtitleController consumes: the gloss HTML for a line, or undefined
 *  (render it as plain text). Synchronous — it serves an in-memory cache and
 *  kicks off the async translate work, calling `onGlossReady` when a line lands. */
export interface GlossProvider {
    glossHtmlFor(text: string, track?: number): string | undefined;
}

// A subtitle cue, as much as prefetch needs (matches asbplayer's SubtitleModel).
export interface CueLike {
    readonly text: string;
    readonly start: number; // ms
    readonly track?: number;
}

// Timing and retries for prefetching line glosses before a cue appears.
const PREFETCH_LOOKAHEAD_MS = 10000;
const PREFETCH_MAX_CUES = 6;
const PREFETCH_TICK_MS = 500;
const MAX_LINE_ATTEMPTS = 3;

export interface GlossSources {
    /** The playing media element, for prefetch timing. */
    readonly video?: () => { currentTime: number } | null | undefined;
    /** All loaded cues, for looking ahead of the playhead. */
    readonly subtitles?: () => CueLike[];
}

/** The coarse reason a line went bare, used to suppress repeats in the debug
 *  log. Not user-visible. */
type WhyKind = 'off' | 'track' | 'no-candidates' | GlossRequestSkipReason;

export class SaviGlossController implements GlossProvider {
    private readonly _settings: Pick<SettingsProvider, 'get'>;
    private readonly _onGlossReady: (text: string) => void;
    private readonly _sources: GlossSources;

    private _enabled = false;
    private _targetLang = '';
    private _glossable = false;
    // INTENTIONALLY never populated (SV-40). This was the old known-lemma
    // cache, keyed by LEMMA — but the client only ever sees SURFACES, and
    // `sabía` (surface) can never match a known `saber` (lemma) in a plain
    // Set lookup. That mismatch is exactly why the gloss decision moved
    // server-side, where the lemmatizer lives: `sabía` and `saber` are the
    // same word there. Populating this again would silently reintroduce the
    // bug — every conjugation of a known word would stay labelled forever,
    // since it could never match its own lemma here. Left in place only so a
    // regression that starts writing to it again gets caught (see the test
    // guarding that it stays empty), not because anything reads it.
    private _known: Set<string> = new Set();
    // FINAL gloss HTML per line ('' = nothing to gloss). A line is present here
    // only once it has settled (success, empty, or gave-up).
    private _lineHtml = new Map<string, string>();
    // Lines currently being translated (dedup guard, separate from _lineHtml so a
    // retry is possible without a permanent empty entry).
    private _inFlight = new Set<string>();
    // Attempts per line — a fully-failed line retries up to MAX_LINE_ATTEMPTS
    // (transient rate-limit/hiccup) before we give up and settle it as ''.
    private _attempts = new Map<string, number>();
    private _prefetchTimer?: ReturnType<typeof setInterval>;
    private readonly _client = new GlossClient(
        () => this._targetLang,
        () => this._refreshTargetLang(),
        (kind, reason) => this._why(kind, reason)
    );

    /** The kind of reason a line went bare — the dedupe key for [`_why`].
     *  Deliberately coarse: counts vary line to line, and re-logging because
     *  "known: 3" became "known: 4" would defeat the whole point. */
    private _lastWhy: WhyKind | undefined;
    private _whyRepeats = 0;

    /** Why a line got no labels.
     *
     *  EVERY reason glossing produces nothing looks identical on screen —
     *  plain subtitles, no error. Track mismatch, no candidate words, a failed
     *  call, and "you already know every word here" are indistinguishable, and
     *  the last one is the common case, so a genuinely broken pipeline reads as
     *  normal operation. That is the same shape as the fallback that hid the
     *  surface-vs-lemma bug for so long, and it cost three rounds of
     *  archaeology to re-learn.
     *
     *  Filter the service-worker console on `savi: gloss` to see the reason.
     *
     *  Logged only when the reason CHANGES, because the healthy case — "you
     *  already know every word here" — is the common one, and at ~900 subtitle
     *  lines an episode a per-line log would both burn work nobody asked for
     *  and drown the rare reason in the frequent one. Steady state is silent;
     *  a transition prints the new reason and how long the previous ran.
     *  `console.debug` keeps it at Verbose level, hidden unless asked for. */
    private _why(kind: WhyKind, reason: string): void {
        if (kind === this._lastWhy) {
            this._whyRepeats += 1; // steady state — say nothing
            return;
        }
        if (this._whyRepeats > 0) {
            console.debug(`savi: gloss — (previous ×${this._whyRepeats + 1})`);
        }
        this._lastWhy = kind;
        this._whyRepeats = 0;
        console.debug(`savi: gloss — ${reason}`);
    }

    constructor(
        settings: Pick<SettingsProvider, 'get'>,
        onGlossReady: (text: string) => void,
        sources: GlossSources = {}
    ) {
        this._settings = settings;
        this._onGlossReady = onGlossReady;
        this._sources = sources;
    }

    /** Read the enabled flag + target language, prefetch the known-word set, and
     *  start looking ahead. Called from the binding's bind(); safe to call again.
     *
     *  "Safe to call again" was a claim, not a property. `_reset()` cleared the
     *  in-flight set while requests were still out, and the prefetch interval
     *  below was assigned WITHOUT clearing an existing one — so a second call
     *  leaked a timer that ticked forever and left the duplicate suppression
     *  looking at an empty set. Result: the same line requested twice,
     *  back-to-back, with identical payloads. Gloss calls are billed per
     *  character downstream, so a duplicate is not merely untidy. */
    async start(): Promise<void> {
        this._stopPrefetch();
        this._reset();
        try {
            const { saviGlossing } = await this._settings.get(['saviGlossing']);
            this._enabled = saviGlossing;
            const { targetLanguage } = await getCachedRoamingSettings();
            this._targetLang = targetLanguage;
            this._glossable = saviGlossing && targetLanguage.length > 0 && isGlossableLanguage(targetLanguage);
            if (!this._glossable) {
                this._why(
                    'off',
                    `off — saviGlossing=${saviGlossing}, targetLanguage=${JSON.stringify(targetLanguage)}`
                );
            }
        } catch {
            this._glossable = false;
        }
        if (this._glossable) {
            // Warm the cloud's Level-2 projection now. SV-40 removed the old
            // bind-time known-set fetch and claimed "the first labels no longer
            // wait on a whole-history projection" — which turned out to be
            // false in the way that matters: the wait didn't disappear, it moved
            // to EVERY line. A cold fold takes ~20s against a remote Postgres,
            // past this client's 8s budget, so the first lines of a video were
            // unglossable until something warmed the cache.
            //
            // Fire-and-forget, and deliberately not awaited: prefetch must start
            // immediately, and the response carries nothing we read. It must
            // NEVER feed a decision path — the surface-vs-lemma gap is exactly
            // why SV-40 moved the decision server-side.
            this._client.warmProjections();
            this._prefetchTimer = setInterval(() => this._prefetchTick(), PREFETCH_TICK_MS);
        }
    }

    /** Clear the prefetch interval if one is running. Idempotent, and the only
     *  place the timer is torn down — assigning over a live interval leaks it,
     *  because the handle is the only reference anyone holds. */
    private _stopPrefetch(): void {
        if (this._prefetchTimer !== undefined) {
            clearInterval(this._prefetchTimer);
            this._prefetchTimer = undefined;
        }
    }

    stop(): void {
        this._stopPrefetch();
        this._reset();
        this._glossable = false;
    }

    private _reset(): void {
        this._lineHtml = new Map();
        this._inFlight = new Set();
        this._attempts = new Map();
        this._client.resetCache();
        this._known = new Set();
    }

    glossHtmlFor(text: string, track?: number): string | undefined {
        if (!this._glossable) {
            return undefined; // already explained once, at start()
        }
        if ((track ?? PRIMARY_TRACK) !== PRIMARY_TRACK) {
            // Only the target-language track is glossed. Worth saying out loud:
            // hover glossing has NO track gate, so a subtitle in another slot
            // gives working hover and dead inline labels — which reads as a
            // broken feature rather than a configuration.
            this._why('track', `skipped — track ${track} is not the primary track`);
            return undefined;
        }
        if (text.trim().length === 0) {
            return undefined;
        }
        const settled = this._lineHtml.get(text);
        if (settled !== undefined) {
            return settled || undefined; // '' → undefined → plain text
        }
        // The showing line takes priority in the translate queue.
        this._maybeCompute(text, true);
        return undefined;
    }

    /** Whether glossing is active for the current language (enabled + a
     *  space-delimited target language). On-demand hover glossing gates on this. */
    get glossable(): boolean {
        return this._glossable;
    }

    /** The lowercased words of `text` currently DISPLAYED with a gloss label
     *  (from the settled line HTML — exact render truth). Empty when the line
     *  hasn't settled yet, nothing was glossed, glossing is off, or the track
     *  isn't the primary one. The encounter reporter samples this at
     *  line-start; a gloss landing later counts as bare exposure, which
     *  matches what the user saw at that moment. */
    glossedLemmasFor(text: string, track?: number): string[] {
        if (!this._glossable || (track ?? PRIMARY_TRACK) !== PRIMARY_TRACK) {
            return [];
        }
        const settled = this._lineHtml.get(text);
        return settled ? glossedLemmasFromHtml(settled) : [];
    }

    /** Like [`glossedLemmasFor`] but each word carries the LABEL it displays
     *  (SV-20) — what the encounter reporter sends so the daemon can persist
     *  the shown translation on the encounter. */
    glossedEntriesFor(text: string, track?: number): GlossedWordEntry[] {
        if (!this._glossable || (track ?? PRIMARY_TRACK) !== PRIMARY_TRACK) {
            return [];
        }
        const settled = this._lineHtml.get(text);
        return settled ? glossedEntriesFromHtml(settled) : [];
    }

    /** The target (learning) language, for the hover module's context. */
    get targetLang(): string {
        return this._targetLang;
    }

    /** Translate even known words on hover. Repeated hovers reuse the result
     *  for the same word and line. Inline labels use a separate cache key. */
    async glossForHover(word: string, lineText: string): Promise<string | undefined> {
        if (!this._glossable) {
            return undefined;
        }
        return this._client.translate(word.toLowerCase(), lineText, true);
    }

    // (SV-40 removed `_loadKnown`. It fetched every known LEMMA once per bind
    // and filtered locally by lowercased SURFACE — a comparison that could
    // never match a conjugation, so `sabía` stayed labelled no matter how well
    // the learner knew `saber`. The decision now travels with each line, made
    // by the only party that owns a lemmatizer. See `glossLine`.)

    // Translate cues starting within the lookahead window so they're cached before
    // they show (hides the per-word DeepL latency). Runs off a timer; no-ops while
    // paused (the upcoming set is unchanged → already computed).
    private _prefetchTick(): void {
        const video = this._sources.video?.();
        const cues = this._sources.subtitles?.();
        if (!video || !cues) {
            return;
        }
        const nowMs = video.currentTime * 1000;
        const upcoming = cues
            .filter(
                (c) =>
                    (c.track ?? PRIMARY_TRACK) === PRIMARY_TRACK &&
                    c.start > nowMs &&
                    c.start <= nowMs + PREFETCH_LOOKAHEAD_MS &&
                    c.text.trim().length > 0
            )
            .sort((a, b) => a.start - b.start)
            .slice(0, PREFETCH_MAX_CUES);
        for (const cue of upcoming) {
            this._maybeCompute(cue.text, false);
        }
    }

    /** Kick off a line's translation unless it's already settled, in flight, or
     *  has exhausted its retries. `priority` marks the on-screen line. */
    private _maybeCompute(text: string, priority: boolean): void {
        if (this._lineHtml.has(text) || this._inFlight.has(text)) {
            return;
        }
        if ((this._attempts.get(text) ?? 0) >= MAX_LINE_ATTEMPTS) {
            return; // gave up after repeated failures
        }
        void this._computeLine(text, priority);
    }

    /**
     * Re-read the roaming target language, on EVERY line rather than once per
     * bind.
     *
     * `start()` races the background's cloud refresh at video load, and a
     * language switched in the app mid-watch never reached a running binding at
     * all — a stale "fr" once glossed half an episode as all-"untokenized",
     * fixable only by a page refresh. A storage.local read per line is nothing;
     * self-healing is not.
     *
     * An empty value is ignored rather than applied: the cache is briefly empty
     * before the first cloud load, and blanking a good language would undo the
     * very staleness fix this exists for.
     */
    private async _refreshTargetLang(): Promise<void> {
        const { targetLanguage } = await getCachedRoamingSettings();
        if (targetLanguage.length > 0 && targetLanguage !== this._targetLang) {
            this._targetLang = targetLanguage;
        }
    }

    private async _computeLine(text: string, priority: boolean): Promise<void> {
        this._inFlight.add(text);
        try {
            // Refresh BEFORE segmenting, not just before the gloss request.
            // `glossLine` re-reads the roaming language per call (0.46.1, for
            // the stale-'fr' bug), but tokenization now depends on the language
            // too — SV-33 made the stoplist and the capitalize-every-noun rule
            // per-language — and it runs here, one step earlier. Without this,
            // the first line after a mid-watch language switch would still be
            // segmented under the OLD language's rules: German nouns dropped as
            // names, or Spanish function words filtered out of French.
            await this._refreshTargetLang();
            const segments = segmentLine(text, this._targetLang);
            const candidates = glossCandidates(segments);
            if (candidates.length === 0) {
                this._why('no-candidates', 'no candidates — every word was punctuation, a function word, or a name');
                this._lineHtml.set(text, ''); // nothing to ask about → settle empty, no retry
                return;
            }
            // ONE round trip for the whole line: the server lemmatizes, decides
            // against the learner's proficiency, and labels the survivors.
            const glosses = await this._client.glossLine(text, candidates, priority);
            if (glosses.size === 0) {
                // Every translation failed — almost always transient (rate limit /
                // provider hiccup). Don't settle '' permanently; allow a bounded
                // retry on the next show/prefetch so the labels can still appear.
                const attempts = (this._attempts.get(text) ?? 0) + 1;
                this._attempts.set(text, attempts);
                if (attempts >= MAX_LINE_ATTEMPTS) {
                    this._lineHtml.set(text, ''); // give up → plain text
                }
                return;
            }
            const html = buildGlossHtml(segments, (lemma) => glosses.get(lemma));
            this._lineHtml.set(text, html);
            // Re-render whenever a gloss resolves — not just for the on-screen line:
            // a prefetch that lands while its cue is only upcoming must still
            // invalidate that cue's (plain) cached HTML so its labels show when it
            // appears. notifyGlossReady invalidates by this exact text.
            if (html.length > 0) {
                this._onGlossReady(text);
            }
        } finally {
            this._inFlight.delete(text);
        }
    }
}
