import type { VideoStudy } from '../watch-review/video-study';
import { noteProblem } from '../player-problems';
import { SaviToken } from '../capture/daemon-client';
import { TokenSpan, boxesEqual, tokenSpanAtOffset, tokenSpanAtPoint } from './hit-test';
import { baseTextOf } from './subtitle-text';
import { SaviWordPanel, WordContext } from './word-panel';
import { HoverLookup } from './hover/HoverLookup';
import { HIDE_GRACE_MS, JAPANESE, lookupTermFor, firstDictGloss } from './hover/dictionary';
import { hitPadFor, renderEntry } from './hover/popup';
export {
    SUBTITLE_CONTAINER,
    lookupTermFor,
    lineElement,
    caretRangeFromPoint,
    type SaviPlaybackControl,
    type SaviHoverAdapter,
} from './hover/dictionary';
export { positionPopup } from './hover/popup';

// The offset-based helpers live in hit-test.ts now; still exported from here
// for their existing importers.
export { rangeForCharSpan, tokenAtOffset, tokenSpanAtOffset } from './hit-test';

export class SaviHoverDictionary extends HoverLookup {
    private _tap = 0;
    private _pendingTap?: AbortController;

    private readonly _cancelTap = () => {
        this._tap++;
        this._pendingTap?.abort();
        this._pendingTap = undefined;
    };

    // A tap can outlive tokenization and dictionary I/O. A seek or play
    // takes precedence, while normal playback may advance to another cue.
    private _beginTap() {
        this._cancelTap();
        const id = this._tap;
        const episode = this._episodeId();
        const media = this._playback();
        const pending = new AbortController();
        this._pendingTap = pending;
        if (media instanceof HTMLMediaElement) {
            for (const event of ['seeking', 'play', 'emptied']) {
                media.addEventListener(event, this._cancelTap, { signal: pending.signal });
            }
        }
        return {
            episode,
            at: (this._videoProvider()?.currentTime ?? NaN) * 1000,
            current: () => id === this._tap && episode === this._episodeId() && media === this._playback(),
            finish: () => {
                pending.abort();
                if (this._pendingTap === pending) this._pendingTap = undefined;
            },
        };
    }

    start() {
        if (this._bound) return;
        this._bound = true;
        document.addEventListener('mousemove', this._onMouseMove, true);
        document.addEventListener('click', this._onClick, true);
        this._prefetchTimer = setInterval(() => void this._prefetch(), 500);
        void this._prefetch();
        document.addEventListener('fullscreenchange', this._onFullscreenChange);
    }

    stop() {
        this._cancelTap();
        this.cancelPlaybackResume();
        this._endReveal();
        if (!this._bound) return;
        this._bound = false;
        clearInterval(this._prefetchTimer);
        this._prefetchTimer = undefined;
        document.removeEventListener('mousemove', this._onMouseMove, true);
        if (this._mouseRaf !== undefined) cancelAnimationFrame(this._mouseRaf);
        this._mouseRaf = undefined;
        this._pendingMouse = undefined;
        document.removeEventListener('click', this._onClick, true);
        document.removeEventListener('fullscreenchange', this._onFullscreenChange);
        this._clear();
        this._panelOpen = false;
        this._wordPanel?.destroy();
        this._wordPanel = null;
    }

    get studyOpen(): boolean {
        return !!this._pendingTap || this._panelOpen;
    }

    get panelOpen(): boolean {
        return this._panelOpen;
    }

    /** True when (x, y) is over savi's own hover surfaces — the dictionary popup
     *  or the transparent word→popup bridge. The binding uses this to keep the
     *  video paused while the cursor moves from a subtitle word onto the popup
     *  (so reaching "+ Add to Anki" doesn't resume playback). */
    isOverHoverSurface(x: number, y: number, target?: EventTarget | null): boolean {
        if (this._panelOpen) {
            return true; // study panel up — tell the binding to keep the video paused
        }
        // Capture listeners can run before the dictionary sees this move.
        // Top-layer targets may not be reported by elementFromPoint.
        if (target === undefined ? this._pointerOnSurface : target instanceof Node && this._popup?.contains(target)) {
            return true;
        }
        const el = document.elementFromPoint(x, y);
        if (!(el instanceof Node)) return false;
        return (!!this._popup && this._popup.contains(el)) || this._isOverBridge(x, y);
    }

    private _isOverBridge(x: number, y: number): boolean {
        if (!this._bridge || this._bridge.style.display === 'none') return false;
        const rect = this._bridge.getBoundingClientRect();
        return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    }

    private _mouseRaf: number | undefined;
    private _pendingMouse: MouseEvent | undefined;
    private _onMouseMove = (event: MouseEvent) => {
        if (this._panelOpen) return;
        // Binding pause ownership reads this during the same event. Keep the
        // cheap top-layer target check synchronous; defer token/layout work.
        this._pointerOnSurface = !!this._popup && event.target instanceof Node && this._popup.contains(event.target);
        this._pendingMouse = event;
        if (this._mouseRaf !== undefined) return;
        this._mouseRaf = requestAnimationFrame(() => {
            this._mouseRaf = undefined;
            const latest = this._pendingMouse;
            this._pendingMouse = undefined;
            // A tap may have opened the full panel since the mousemove.
            if (latest && this._bound && !this._panelOpen) this._handleMouseMove(latest);
        });
    };

    private _handleMouseMove = (event: MouseEvent) => {
        const line = this._resolveLine(event.target, event.clientX, event.clientY);
        if (!line) {
            const target = event.target;
            const onPopup = !!this._popup && target instanceof Node && this._popup.contains(target);
            const onBridge = this._isOverBridge(event.clientX, event.clientY);
            this._pointerOnSurface = onPopup || onBridge;
            if (onPopup || onBridge) {
                // Empty space in the gap keeps the popup reachable. Actual text
                // resolves above and takes priority, allowing direct line-to-line hover.
                this._cancelHide();
                return;
            }
            // Off the line and not on the popup/bridge: give the cursor a beat to
            // reach the popup before hiding.
            this._scheduleHide();
            return;
        }
        // On a subtitle line. A pending hide is cancelled only once a word is
        // actually hit (_applyTokens): roaming the translation line or a cue's
        // punctuation is leaving, as far as the popup is concerned.
        this._pointerOnSurface = false;
        const { clientX, clientY } = event;
        void this._handleHover(line, clientX, clientY);
    };

    private _scheduleHide() {
        if (this._hideTimer !== undefined) return; // already counting down
        this._hideTimer = setTimeout(() => {
            this._hideTimer = undefined;
            this._clear();
        }, HIDE_GRACE_MS);
    }

    private async _handleHover(line: HTMLElement, x: number, y: number) {
        const generation = ++this._generation;
        const text = baseTextOf(line).trimEnd();
        if (!text || !JAPANESE.test(text)) {
            // The translation line: leaving, as far as the popup is concerned —
            // the same grace as leaving into the video, not an instant blink-off.
            this._scheduleHide();
            return;
        }
        // Prepared words render in this event. Cold lookups use the local
        // tokenizer/dictionary; the hover path never calls an LLM.
        try {
            const at = (this._videoProvider()?.currentTime ?? NaN) * 1000;
            const available = this._tokenize(text);
            const tokens = Array.isArray(available) ? available : await available;
            if (generation !== this._generation || baseTextOf(line).trimEnd() !== text) return;
            await this._applyTokens(line, text, x, y, tokens, generation, at);
        } catch {
            if (generation === this._generation) this._clear();
        }
    }

    /** Box the word under (x, y) and show its rule-based dictionary popup. */
    private async _applyTokens(
        line: HTMLElement,
        text: string,
        x: number,
        y: number,
        tokens: SaviToken[],
        generation: number,
        at = (this._videoProvider()?.currentTime ?? NaN) * 1000
    ) {
        // By geometry, not by caret: the word whose glyph boxes contain the
        // cursor (hit-test.ts says what the caret got wrong).
        const span = tokenSpanAtPoint(line, tokens, x, y, hitPadFor(line));
        if (!span || !JAPANESE.test(span.token.text)) {
            // Between words, on punctuation, in a row's padding: the cursor is
            // usually on its way to the next word or up to the popup, so the last
            // word's box and popup linger through the grace instead of blinking
            // off at every 「(」 — the same grace as leaving the line.
            this._scheduleHide();
            return;
        }
        this._cancelHide();

        // Box the word under the cursor whether or not it resolves to an entry
        // — every word gets the outline, like Language Reactor. One box per row
        // the word occupies, so a word that wraps is boxed on both rows rather
        // than by one box spanning them. Anchor by identity and keep following
        // it: if the page moves the word (chrome fade, subtitle reflow), the
        // visuals move WITH it.
        const hitIndex = Math.max(0, span.boxes.indexOf(span.hit));
        this._anchor = { line, start: span.start, end: span.end, text, hitIndex };
        this._highlightBoxes(line, span.boxes);
        this._startTracking();

        // Look up the dictionary form — fall back to the surface so words without
        // a lemma (しかし, そこ, 東京) get defined instead of skipped.
        const term = lookupTermFor(span.token);
        const previous =
            this._currentSpan?.term === term && this._currentSpan.cue === text ? this._currentSpan : undefined;
        const capture = previous?.capture.current(at) ? previous.capture : this._captureText(text, at);
        if (
            previous &&
            previous.capture === capture &&
            previous.start === span.start &&
            previous.end === span.end &&
            previous.token.text === span.token.text &&
            previous.token.reading === span.token.reading
        ) {
            // A wrapped occurrence can move without changing the selection.
            this._aimPopup(line, span.boxes, hitIndex);
            return;
        }
        // Reuse the definition, but bind the buttons and reading to the new occurrence.
        const available = previous?.result ?? this._lookupDict(term);
        const result = available instanceof Promise ? await available : available;
        if (generation !== this._generation) {
            return;
        }
        // Layout can change while the dictionary request is in flight.
        const current = this._anchorBoxes();
        if (!current) {
            this._clear();
            return;
        }
        if (!boxesEqual(current, this._lastBoxes)) {
            this._placeHighlight(line, current, true);
        }
        // Show the popup when there's anything useful — a definition OR just a
        // kanji breakdown (so even an unknown compound still teaches its kanji).
        if (result.entries.length === 0 && result.kanji.length === 0) {
            this._hidePopup();
            return;
        }
        this._currentSpan = { token: span.token, start: span.start, end: span.end, term, cue: text, capture, result };
        const popup = this._ensurePopup();
        this._popupContent!.replaceChildren(
            renderEntry(
                term,
                span.token,
                result.entries,
                result.kanji,
                (button) => void this._mine(text, span.token, term, button, capture.lineText),
                () => {
                    if (!capture.current((this._videoProvider()?.currentTime ?? NaN) * 1000)) {
                        this._clear();
                        this._toast('The subtitle changed. Select the word again.', 'warn');
                        return;
                    }
                    void this._openWordDetail(text, span);
                }
            )
        );
        popup.style.display = 'block';
        // The word's meaning is now on screen — a hover_glossed encounter with
        // the shown label (SV-20). Kanji-only results reveal no label ('').
        this._noteReveal(text, span.token.text, firstDictGloss(result.entries));
        this._aimPopup(line, current, hitIndex);
    }

    /** Tap handler: open the study panel for a Japanese subtitle word. */
    private _onClick = (event: MouseEvent) => {
        const line = this._resolveLine(event.target, event.clientX, event.clientY);
        if (!line) {
            return; // not on a subtitle — let the click through (video controls, etc.)
        }
        const text = baseTextOf(line).trimEnd();
        if (!text || !JAPANESE.test(text)) {
            return;
        }
        // Swallow the tap so it doesn't also toggle the video's play/pause.
        event.preventDefault();
        event.stopPropagation();
        void this._openWordDetailAt(line, text, event.clientX, event.clientY);
    };

    /** The study panel for the word under (x, y) — the same geometric hit-test
     *  as the hover, so a tap opens the word the box is on. Nothing opens on
     *  punctuation or in the line's padding. */
    private async _openWordDetailAt(line: HTMLElement, text: string, x: number, y: number) {
        const tap = this._beginTap();
        try {
            const study = this._studySelection?.(text);
            // Capture the active cue before tokenization or dictionary I/O can fall behind playback.
            const neighbors = this._neighborsOf(text);
            const tokens = await this._tokenize(text);
            if (!tap.current()) return;
            if (!line.isConnected || baseTextOf(line).trimEnd() !== text) return;
            const span = tokenSpanAtPoint(line, tokens, x, y, hitPadFor(line));
            if (span) await this._openWordDetail(text, span, study ?? null, tap, neighbors);
        } catch {
            if (!tap.current()) return;
            this._clear();
            this._toast('Dictionary unavailable. Please try again.', 'warn');
        } finally {
            tap.finish();
        }
    }

    /** Open the tap panel for `span`'s word: full dictionary entry + kanji
     *  immediately, then the AI in-context reading + whole-line breakdown fetched
     *  on demand. This is the ONLY place the segmentation LLM runs, so a slow or
     *  failed call only ever affects this panel — never the hover popup. */
    private async _openWordDetail(
        text: string,
        span: TokenSpan,
        study: VideoStudy | null | undefined = this._studySelection?.(text),
        tap = this._beginTap(),
        neighbors = this._neighborsOf(text)
    ) {
        const { current, episode } = tap;
        if (!JAPANESE.test(span.token.text)) {
            tap.finish();
            return;
        }
        const term = lookupTermFor(span.token);
        const capture = this._captureText(text, tap.at);
        let dict;
        try {
            dict = await this._lookupDict(term);
        } catch {
            if (!current()) return;
            noteProblem('dictionary');
            dict = { entries: [], kanji: [] };
        } finally {
            tap.finish();
        }
        if (!current()) return;
        this._clear(); // the hover popup and highlight give way to the full panel
        // Opening the study panel is MINING intent, not a failure to recall —
        // the panel is where the "+ Add to Anki" button lives. Retract before
        // the reveals below so neither the dictionary headline nor the AI
        // in-context gloss can claim a dwell for this word (the retraction is
        // sticky across later reveals of the same word, by design).
        this._onRetract?.(text, span.token.text);
        const panel = this._ensureWordPanel();
        panel.show({
            study: study?.cue.lang.split('-')[0] === 'ja' ? study : undefined,
            term,
            token: span.token,
            entries: dict.entries,
            kanji: dict.kanji,
            onMine: (button) => void this._mine(text, span.token, term, button, capture.lineText),
        });
        // A deliberate tap-open study of the word — record the reveal with the
        // dictionary headline (upgraded below if the AI in-context gloss lands).
        this._noteReveal(text, span.token.text, firstDictGloss(dict.entries));
        // Pause the video while the study panel is up and KEEP it paused until the
        // user dismisses it — independent of the cursor or the hover-pause setting.
        // (isOverHoverSurface returns true while _panelOpen, so the binding's
        // hover-resume can't fire; we resume on close only when WE were the pauser.)
        this._panelOpen = true;
        const video = this._playback();
        if (video && !video.paused && !this._playbackControl?.pauseAlreadyOwned?.()) {
            this.cancelPlaybackResume();
            this._pauseVideo(video);
            this._pausedForPanel = true;
            this._panelPlayback = video;
            this._panelEpisode = episode;
            if (video instanceof HTMLMediaElement) {
                video.addEventListener('play', this._manualPlayback);
                video.addEventListener('seeking', this._manualPlayback);
                video.addEventListener('emptied', this._manualPlayback);
            }
        }
        // Make sure the daemon has the whole-episode transcript (once per episode) so
        // the AI explanation + segmentation can ground in the episode gist — not just
        // the ±2 neighbouring lines — even when you only ever tap (never mine). Awaited
        // so the FIRST tap of an episode already benefits; a no-op on later taps.
        // Skipped entirely when the page has no stable id yet — grounding the
        // AI in an episode we cannot name would file the transcript under a
        // throwaway id.
        const transcriptEpisodeId = this._episodeId();
        if (transcriptEpisodeId !== undefined) {
            await this._maybeSendTranscript(transcriptEpisodeId).catch(() => {});
        }
        if (!current()) return;
        // AI in-context — fired ONLY here, on a deliberate tap. Far fewer calls than
        // per-hover (so the providers stop rate-limiting), and a slow/failed call
        // degrades to a graceful "unavailable" inside the panel.
        this._segment(text, neighbors)
            .then(({ tokens: aiTokens, unavailable }) => {
                if (!current()) return;
                let featured: WordContext | null = null;
                if (aiTokens) {
                    const aiSpan = tokenSpanAtOffset(aiTokens, span.start);
                    if (aiSpan) {
                        featured = { gloss: aiSpan.token.gloss, grammar: aiSpan.token.grammar };
                    }
                }
                panel.setContext(featured, aiTokens, unavailable);
                // The AI in-context gloss is the best label for this exact
                // sentence — overwrite the dictionary headline on the pending
                // encounter (the line is still open: the panel pauses playback).
                if (featured?.gloss) {
                    this._noteReveal(text, span.token.text, featured.gloss);
                }
            })
            .catch(() => {
                if (current()) panel.setContext(null, null);
            });
        // In parallel, fetch the detailed "explain like a sensei" note for the
        // tapped word and fill the panel's teaching section when it lands.
        this._explainWord(text, span.token.text, span.token.reading, span.start, neighbors)
            .then(({ explanation, unavailable }) => {
                if (current()) panel.setExplanation(explanation, unavailable);
            })
            .catch(() => {
                if (current()) panel.setExplanation(null);
            });
        // Full RTK/KANJIDIC kanji breakdown (readings, components, mnemonic stories,
        // example compounds) — upgrades the panel's compact kanji section.
        this._lookupKanji(term)
            .then((kanji) => {
                if (current()) panel.setKanji(kanji);
            })
            .catch(() => {});
    }

    private _ensureWordPanel(): SaviWordPanel {
        if (!this._wordPanel) {
            this._wordPanel = new SaviWordPanel(() => this._onPanelClosed());
        }
        return this._wordPanel;
    }

    /** The study panel was dismissed. If WE paused the video for it, resume; if the
     *  hover-pause feature paused it, clearing _panelOpen lets the binding resume on
     *  the next mouse move (or stay paused, per the user's hover-pause mode). */
    private _onPanelClosed() {
        this._cancelTap();
        this._endReveal();
        this._panelOpen = false;
        if (this._pausedForPanel) {
            const video = this._playback();
            const owned = video === this._panelPlayback && this._episodeId() === this._panelEpisode;
            this.cancelPlaybackResume();
            if (video && owned && video.paused) {
                this._playVideo(video);
            }
        }
    }

    /** Through the binding's pair when it gave us one and no adapter owns
     *  playback (Spotify's does) — on Netflix a raw `video.pause()`/`play()`
     *  fights the player — else the media object itself. */
    private _pauseVideo(media: Pick<HTMLMediaElement, 'pause'>) {
        if (this._playbackControl && !this._adapter) {
            this._playbackControl.pause();
        } else {
            media.pause();
        }
    }

    private _playVideo(media: Pick<HTMLMediaElement, 'play'>) {
        if (this._playbackControl && !this._adapter) {
            this._playbackControl.play();
        } else {
            void media.play().catch(() => {});
        }
    }
}
