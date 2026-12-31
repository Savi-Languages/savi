import type { VideoStudy } from '../../watch-review/video-study';
import type { TokenSpan } from '../hit-test';
import { baseTextOf } from '../subtitle-text';
import { SaviKanjiFull, SaviToken } from '../../capture/daemon-client';
import {
    Box,
    boxBottom,
    boxRight,
    highlightBoxes,
    popupAnchor,
    textExtent,
    boxesEqual,
    fragmentBoxes,
} from '../hit-test';
import { SaviDictResponse } from '../../messages';
import { SerializableSubtitle } from '../../subtitles/subtitle-serializer';
import { deriveEpisodeId } from '../../watch-review/episode';
import { SaviWordPanel } from '../word-panel';
import { hostOverlay } from '@/services/top-layer';
import {
    type SaviHoverAdapter,
    type SaviPlaybackControl,
    lineElement,
    sendToBackground,
    LANG,
    DICT_CACHE_MAX,
} from './dictionary';
import { positionPopup, HIGHLIGHT_STYLE, POPUP_KEEP, POPUP_STYLE, ARROW_SIZE, HIGHLIGHT_KEEP } from './popup';

export abstract class HoverSurface {
    // AI segmentations only — a rule-based fallback is never cached (see _segment).
    protected readonly _segmentCache = new Map<string, SaviToken[]>();
    protected readonly _explainCache = new Map<string, string | null>();
    protected readonly _kanjiCache = new Map<string, SaviKanjiFull[]>();
    protected _wordPanel: SaviWordPanel | null = null;
    protected _panelOpen = false; // the tap study panel is up → keep the video paused
    protected _pausedForPanel = false; // WE paused the video for the panel, so WE resume
    private readonly _dictCache = new Map<string, { result: SaviDictResponse; expiresAt: number }>();
    private readonly _dictFlights = new Map<string, Promise<SaviDictResponse>>();
    protected _prefetchTimer: ReturnType<typeof setInterval> | undefined;
    protected _prefetching = false;
    protected _prefetchRetryAt = 0;
    protected _panelPlayback: Pick<HTMLMediaElement, 'paused' | 'pause' | 'play'> | null = null;
    protected _panelEpisode: string | undefined;
    protected _popup: HTMLDivElement | null = null;
    protected _popupContent: HTMLDivElement | null = null;
    private _arrow: HTMLDivElement | null = null;
    /** One outline per row the boxed word occupies (a wrapped word has two);
     *  extras beyond the current word stay hidden. */
    protected _highlights: HTMLDivElement[] = [];
    /** The subtitle line element the highlight box currently sits on, and the
     *  row (top edge) it is on. Moves along that row glide; a move to any other
     *  row or line snaps. See _highlightBoxes. */
    private _highlightLine: HTMLElement | null = null;
    /** The WORD the visuals are anchored to (line element + char span + which
     *  of its row fragments the cursor was on), so the boxes and popup can
     *  follow it when the page moves it. The geometry measured at hover time
     *  goes stale in seconds on Netflix: hovering pauses the video, the player
     *  chrome fades a beat later, and the bottom-anchored subtitle block shifts
     *  back down — leaving fixed-position boxes ringing empty pixels above the
     *  word. The word's IDENTITY is stable; its position isn't. */
    protected _anchor: { line: HTMLElement; start: number; end: number; text: string; hitIndex: number } | null = null;
    private _trackRaf: number | null = null;
    /** The last glyph boxes applied to the visuals, to skip no-op writes per frame. */
    protected _lastBoxes: Box[] | null = null;
    private _highlightTop: number | null = null;
    protected _bridge: HTMLDivElement | null = null; // transparent gap-cover from word up to popup
    /** Every body-level overlay and its top-layer bookkeeping, so all of them
     *  can be re-hosted when fullscreen toggles (SV-44). */
    private readonly _hosted = new Map<HTMLElement, { promoted: boolean; keep: Partial<CSSStyleDeclaration> }>();
    /** The last mousemove landed on the popup or the bridge. */
    protected _pointerOnSurface = false;
    protected _toastEl: HTMLDivElement | null = null; // standalone mine-result toast (outlives the popup)
    protected _toastTimer: number | null = null;
    private _cursorLine: HTMLElement | null = null; // line we set cursor:pointer on
    protected _currentSpan?: TokenSpan & {
        term: string;
        cue: string;
        capture: { lineText: string | undefined; current(when: number): boolean };
        result: SaviDictResponse;
    };
    protected _hideTimer: ReturnType<typeof setTimeout> | undefined; // delayed hide, cancellable
    protected _generation = 0; // bumps to cancel stale async work
    protected _bound = false;

    // Episodes whose full transcript we've already uploaded this session, so we
    // send it at most once per episode (it's the whole subtitle file).
    protected readonly _transcriptSentFor = new Set<string>();

    /** @param _videoProvider returns the bound media element, so a mined card
     *  can screenshot the current frame. Defaults to none (no screenshot).
     *  @param _onReveal called when a word's meaning was actually SHOWN to the
     *  user (hover popup / tap panel), with the line, the word surface, and
     *  the displayed gloss — the encounter reporter records it as a
     *  hover_glossed encounter carrying the label (SV-20). This is what makes
     *  the JA path feed the reviewer at all.
     *  @param _onRevealEnd the meaning stopped showing — closes the dwell the
     *  reporter started at `_onReveal`. Level 2 needs to know how long a word
     *  was READ to tell a lookup from a cursor passing through.
     *  @param _onRetract the user MINED this word (added a card, or opened the
     *  study panel). That makes the reveal collection rather than failed
     *  recall, so no dwell is claimed for it and the card is never lapsed.
     *  @param _adapter a platform's own line/episode/playback resolution (Spotify).
     *  @param _playbackControl the binding's Netflix-aware pause/play pair — see
     *  {@link SaviPlaybackControl}. Absent → the media object itself. */
    constructor(
        protected readonly _videoProvider: () => HTMLMediaElement | null = () => null,
        protected readonly _subtitleProvider: () => SerializableSubtitle[] = () => [],
        private readonly _onReveal?: (lineText: string, word: string, gloss: string) => void,
        private readonly _onRevealEnd?: (lineText: string, word: string) => void,
        protected readonly _onRetract?: (lineText: string, word: string) => void,
        protected readonly _adapter?: SaviHoverAdapter,
        protected readonly _playbackControl?: SaviPlaybackControl,
        protected readonly _studySelection?: (text: string) => VideoStudy | undefined
    ) {}

    protected _episodeId() {
        return this._adapter ? this._adapter.episodeId() : deriveEpisodeId(location.href, document.title);
    }
    protected _playback() {
        return this._adapter ? this._adapter.playback() : this._videoProvider();
    }
    protected _resolveLine(target: EventTarget | null, x: number, y: number) {
        return this._adapter ? this._adapter.resolveLine(target, x, y) : lineElement(target);
    }

    /** A platform control superseded Savi's pause ownership. */
    cancelPlaybackResume() {
        if (this._panelPlayback instanceof HTMLMediaElement) {
            this._panelPlayback.removeEventListener('play', this._manualPlayback);
            this._panelPlayback.removeEventListener('seeking', this._manualPlayback);
            this._panelPlayback.removeEventListener('emptied', this._manualPlayback);
        }
        this._pausedForPanel = false;
        this._panelPlayback = null;
    }
    protected readonly _manualPlayback = () => this.cancelPlaybackResume();

    /** The reveal currently on screen, so its dwell can be closed when the
     *  popup or panel goes away. */
    private _revealed: { line: string; word: string } | null = null;

    /** Record that `word`'s meaning is on screen, closing any previous one. */
    protected _noteReveal(line: string, word: string, gloss: string): void {
        if (this._revealed && this._revealed.word !== word) {
            this._endReveal();
        }
        this._revealed = { line, word };
        this._onReveal?.(line, word, gloss);
    }

    /** Close the on-screen reveal's dwell, if any. Idempotent. */
    protected _endReveal(): void {
        if (this._revealed) {
            this._onRevealEnd?.(this._revealed.line, this._revealed.word);
            this._revealed = null;
        }
    }

    protected _cancelHide() {
        if (this._hideTimer !== undefined) {
            clearTimeout(this._hideTimer);
            this._hideTimer = undefined;
        }
    }

    /** Aim the popup and its bridge at row fragment `hitIndex` of `boxes` — the
     *  one the cursor is on — above or below the whole cue (see positionPopup).
     *  A no-op while the popup is hidden. */
    protected _aimPopup(line: HTMLElement, boxes: Box[], hitIndex: number) {
        if (!this._popup || this._popup.style.display === 'none') return;
        const hit = boxes[Math.min(hitIndex, boxes.length - 1)];
        const anchor = popupAnchor(hit, textExtent(line));
        positionPopup(this._popup, this._arrow!, anchor, hit.height);
        this._positionBridge(anchor);
    }

    protected _lookupDict(term: string): SaviDictResponse | Promise<SaviDictResponse> {
        const cached = this._dictCache.get(term);
        if (cached && cached.expiresAt > Date.now()) return cached.result;
        const flight = this._dictFlights.get(term);
        if (flight) return flight;
        const pending = sendToBackground<SaviDictResponse>({ command: 'savi-dict', lang: LANG, term })
            .then((res) => {
                const result: SaviDictResponse = { entries: res.entries ?? [], kanji: res.kanji ?? [] };
                if (this._dictCache.size >= DICT_CACHE_MAX) {
                    const oldest = this._dictCache.keys().next().value;
                    if (oldest !== undefined) this._dictCache.delete(oldest);
                }
                // The background also returns an empty result when offline.
                // Retry misses shortly instead of caching an outage indefinitely.
                const expiresAt = result.entries.length || result.kanji.length ? Infinity : Date.now() + 5000;
                this._dictCache.set(term, { result, expiresAt });
                return result;
            })
            .finally(() => this._dictFlights.delete(term));
        this._dictFlights.set(term, pending);
        return pending;
    }

    /** Outline the word's glyph rows — one box per row it occupies. */
    protected _highlightBoxes(line: HTMLElement, boxes: Box[]) {
        if (boxes.length === 0) {
            this._hideHighlight();
            return;
        }
        // The box GLIDES between words (60ms transition on left/top/width/height)
        // so it reads as one cursor sliding along a row. That's right within a
        // row and wrong anywhere else: hopping from a word on the Japanese line
        // to a word on the English line beneath, to the next cue's line after
        // the previous one is gone, or to the other row of the same wrapped cue
        // slid the box diagonally across the video, which reads as the subtitle
        // scrolling. Same story when the box was last left on some far-away word
        // and reappears here. Glide only when a single box stays on the same row
        // of the same line element; otherwise snap, and re-enable the transition
        // on the next frame so the NEXT within-row move glides.
        const first = this._highlights[0];
        const sameRow =
            this._highlightLine === line &&
            this._highlightTop !== null &&
            first !== undefined &&
            first.style.display !== 'none' &&
            boxes.length === 1 &&
            this._lastBoxes?.length === 1 &&
            Math.abs(boxes[0].top - this._highlightTop) < Math.min(boxes[0].height, this._lastBoxes[0].height) / 2;
        this._placeHighlight(line, boxes, !sameRow);
        // The subtitle container forces cursor:text; signal the word is
        // clickable with a pointer while it's boxed.
        if (this._cursorLine !== line) {
            if (this._cursorLine) this._cursorLine.style.cursor = '';
            line.style.cursor = 'pointer';
            this._cursorLine = line;
        }
    }

    /** Write the boxes' geometry, one outline per row. `snap` suppresses the
     *  glide for this placement (cross-row hops, and the anchor tracker
     *  following a layout shift — gliding there reads as the box chasing the
     *  subtitle). */
    protected _placeHighlight(line: HTMLElement, boxes: Box[], snap: boolean) {
        // Japanese cues carry letter-spacing, which each row's box includes as
        // trailing space on the right — drop it so the box ends at the last
        // glyph instead of reaching into the next word. Small horizontal room,
        // a touch more vertical.
        const trailing = parseFloat(getComputedStyle(line).letterSpacing) || 0;
        const shown = highlightBoxes(boxes, trailing);
        shown.forEach((box, i) => {
            const el = this._ensureHighlight(i);
            const snapThis = snap || i > 0;
            if (snapThis) {
                el.style.transition = 'none';
            }
            el.style.left = `${box.left}px`;
            el.style.top = `${box.top}px`;
            el.style.width = `${box.width}px`;
            el.style.height = `${box.height}px`;
            el.style.display = 'block';
            if (snapThis) {
                // Force the style flush at the snapped position before restoring
                // the transition, or the browser coalesces both writes and glides
                // anyway.
                void el.offsetWidth;
                el.style.transition = HIGHLIGHT_STYLE.transition ?? '';
            }
        });
        for (const el of this._highlights.slice(shown.length)) {
            el.style.display = 'none';
        }
        this._highlightLine = line;
        this._highlightTop = boxes[0]?.top ?? null;
        this._lastBoxes = boxes.map((box) => ({ ...box }));
    }

    // ── Anchor tracking ─────────────────────────────────────────────────────
    // While the highlight is visible, re-measure the anchored word every frame
    // and move the visuals when the PAGE moved the word. The classic trigger:
    // hover pauses the video, Netflix's control chrome fades out a couple of
    // seconds later, and the bottom-anchored subtitle block drops back down —
    // with a one-shot rect, the box and popup stayed floating where the word
    // USED to be. Measure only while visible; write styles only on change.

    protected _startTracking() {
        if (this._trackRaf === null) {
            this._trackRaf = requestAnimationFrame(this._trackTick);
        }
    }

    private _stopTracking() {
        if (this._trackRaf !== null) {
            cancelAnimationFrame(this._trackRaf);
            this._trackRaf = null;
        }
        this._anchor = null;
        this._lastBoxes = null;
    }

    /** The anchored word's glyph boxes as laid out NOW — null once the cue is
     *  gone, replaced, or no longer laid out. */
    protected _anchorBoxes(): Box[] | null {
        const anchor = this._anchor;
        if (!anchor || !anchor.line.isConnected || baseTextOf(anchor.line).trimEnd() !== anchor.text) {
            return null;
        }
        const boxes = fragmentBoxes(anchor.line, anchor.start, anchor.end);
        return boxes.length > 0 ? boxes : null;
    }

    private _trackTick = () => {
        this._trackRaf = null;
        const anchor = this._anchor;
        if (!anchor) return;
        const boxes = this._anchorBoxes();
        if (!boxes) {
            // A replaced, removed or hidden cue no longer anchors this lookup.
            this._clear();
            return;
        }
        if (!boxesEqual(boxes, this._lastBoxes)) {
            this._placeHighlight(anchor.line, boxes, true);
            this._aimPopup(anchor.line, boxes, anchor.hitIndex);
        }
        this._startTracking();
    };

    protected _clear() {
        this._cancelHide();
        this._hidePopup();
        this._hideHighlight();
    }

    protected _hidePopup() {
        this._endReveal();
        this._currentSpan = undefined;
        this._pointerOnSurface = false;
        this._generation++;
        if (this._popup) this._popup.style.display = 'none';
        if (this._bridge) this._bridge.style.display = 'none';
    }

    private _hideHighlight() {
        this._stopTracking();
        for (const el of this._highlights) el.style.display = 'none';
        this._highlightLine = null;
        this._highlightTop = null;
        if (this._cursorLine) {
            this._cursorLine.style.cursor = '';
            this._cursorLine = null;
        }
    }

    protected _ensurePopup(): HTMLDivElement {
        if (this._popup) {
            this._host(this._popup, POPUP_KEEP);
            return this._popup;
        }
        const popup = document.createElement('div');
        popup.className = 'savi-dict-popup';
        Object.assign(popup.style, POPUP_STYLE);
        // Keep it alive while the cursor is on the popup itself.
        popup.addEventListener('mouseenter', () => {
            this._cancelHide();
        });

        const content = document.createElement('div');
        content.dataset.saviPopupContent = '';
        popup.appendChild(content);

        // Triangle that points from the popup to the word (border colors set in
        // positionPopup depending on whether the popup sits above or below).
        const arrow = document.createElement('div');
        Object.assign(arrow.style, {
            position: 'absolute',
            width: '0',
            height: '0',
            borderLeft: `${ARROW_SIZE}px solid transparent`,
            borderRight: `${ARROW_SIZE}px solid transparent`,
        });
        popup.appendChild(arrow);

        this._popup = popup;
        this._popupContent = content;
        this._arrow = arrow;
        this._host(popup, POPUP_KEEP);
        return popup;
    }

    /** Keep a body-level overlay paintable under the current fullscreen state
     *  (SV-44): inside the fullscreen element on streaming sites, in the top
     *  layer over a bare fullscreen video. Fullscreen renders only the
     *  fullscreened element's subtree, so a body-level popup exists, gets
     *  positioned, and is never painted — which is how the whole hover
     *  dictionary went invisible the moment the player went fullscreen, long
     *  after line detection there was fixed. Runs on every show, so an overlay
     *  created windowed follows the player in. */
    protected _host(el: HTMLElement, keep: Partial<CSSStyleDeclaration>) {
        const hosted = this._hosted.get(el) ?? { promoted: false, keep };
        hosted.promoted = hostOverlay(el, hosted.promoted, keep);
        this._hosted.set(el, hosted);
    }

    /** Fullscreen toggled: whatever the hover had up is anchored to a layout
     *  that no longer exists — take it down — and every overlay moves into or
     *  out of the fullscreen element (or the top layer). The tap panel stays
     *  up across the toggle, re-hosted: it paused the video and must remain
     *  dismissable. */
    protected _onFullscreenChange = () => {
        this._clear();
        this._hosted.forEach((hosted, el) => {
            hosted.promoted = hostOverlay(el, hosted.promoted, hosted.keep);
        });
        this._wordPanel?.rehost();
    };

    /** The `i`th outline box, created on demand (one per row of the boxed word). */
    private _ensureHighlight(i: number): HTMLDivElement {
        while (this._highlights.length <= i) {
            const el = document.createElement('div');
            el.className = 'savi-dict-highlight';
            Object.assign(el.style, HIGHLIGHT_STYLE);
            this._highlights.push(el);
        }
        this._host(this._highlights[i], HIGHLIGHT_KEEP);
        return this._highlights[i];
    }

    private _ensureBridge(): HTMLDivElement {
        if (this._bridge) {
            this._host(this._bridge, {});
            return this._bridge;
        }
        const el = document.createElement('div');
        el.className = 'savi-dict-bridge';
        Object.assign(el.style, {
            position: 'fixed',
            zIndex: '2147483646', // geometry only; underlying words remain interactive
            pointerEvents: 'none',
            background: 'transparent',
            padding: '0',
            display: 'none',
        });
        this._bridge = el;
        this._host(el, {});
        return el;
    }

    // Geometry-only corridor keeps the popup open across blank space without
    // intercepting hover or clicks on neighboring subtitle lines. Spans from
    // the hovered CUE (the anchor) up to the popup.
    private _positionBridge(word: Box) {
        const popup = this._popup;
        const bridge = this._ensureBridge();
        if (!popup) return;
        const pr = popup.getBoundingClientRect();
        const wordBottom = boxBottom(word);
        const left = Math.min(word.left, pr.left);
        const right = Math.max(boxRight(word), pr.right);
        let top: number;
        let height: number;
        if (pr.top >= wordBottom) {
            top = wordBottom; // popup sits below the word
            height = pr.top - wordBottom;
        } else {
            top = pr.bottom; // popup sits above the word (the usual case)
            height = word.top - pr.bottom;
        }
        const pad = 2; // overlap the word + popup so there's no 1px dead seam
        bridge.style.left = `${left}px`;
        bridge.style.top = `${top - pad}px`;
        bridge.style.width = `${Math.max(0, right - left)}px`;
        bridge.style.height = `${Math.max(0, height) + pad * 2}px`;
        bridge.style.display = 'block';
    }
}
