import { noteProblem } from '../../player-problems';
import { subtitleTokens } from '../../token-cache';
import { SaviKanjiFull, SaviToken } from '../../capture/daemon-client';
import {
    SaviCaptureFrameResponse,
    SaviEpisodeTranscriptResponse,
    SaviMineLineResponse,
    SaviSegmentLineResponse,
    SaviExplainWordResponse,
    SaviKanjiResponse,
    SaviAiUnavailable,
} from '../../messages';
import { serializeToSrt } from '../../subtitles/subtitle-serializer';
import { friendlySaviError } from '../../savi-errors';
import { cropAndResize } from '@/lib/image-transformer';
import { HoverSurface } from './HoverSurface';
import { cueBaseText } from '../subtitle-text';
import { matchingCues } from '../../watch-review/interest/cue';
import { LANG, JAPANESE, lookupTermFor, sendToBackground, TOKENIZE_CACHE_MAX, SHOT_MAX_WIDTH } from './dictionary';
import { TOAST_KEEP } from './popup';

export abstract class HoverLookup extends HoverSurface {
    protected _tokenize(text: string): SaviToken[] | Promise<SaviToken[]> {
        return subtitleTokens.peek(LANG, text) ?? subtitleTokens.get(LANG, text);
    }

    /** Warm at most two primary cues within five seconds of the playhead.
     *  Sequential requests bound background load; hover shares their cache and
     *  in-flight requests. Preparation never displays or records a reveal. */
    protected async _prefetch() {
        if (!this._bound || this._prefetching || Date.now() < this._prefetchRetryAt) return;
        const video = this._videoProvider();
        if (!video || !Number.isFinite(video.currentTime)) return;
        const now = video.currentTime * 1000;
        const cues = this._subtitleProvider()
            .filter((cue) => cue.track === 0 && cue.end >= now && cue.start <= now + 5000 && JAPANESE.test(cue.text))
            .sort((a, b) => a.start - b.start)
            .slice(0, 2);
        this._prefetching = true;
        try {
            for (const cue of cues) {
                if (!this._bound) return;
                const tokens = await this._tokenize(cueBaseText(cue.text).trimEnd());
                const terms = new Set(tokens.filter((token) => JAPANESE.test(token.text)).map(lookupTermFor));
                for (const term of terms) {
                    if (!this._bound) return;
                    await this._lookupDict(term);
                }
            }
        } catch {
            // Offline/unavailable: hover can retry, background work backs off.
            this._prefetchRetryAt = Date.now() + 5000;
        } finally {
            this._prefetching = false;
        }
    }

    /** AI segmentation for a line (cached). `tokens` is null when the daemon fell
     *  back to rule-based (feature off / no account / offline / a split that
     *  wouldn't reconcile) — the caller then keeps the rule-based render — and
     *  `unavailable` says why, so the panel can name the reason honestly.
     *
     *  ONLY successes are cached, for the same reason as `_explainWord`: a cached
     *  fallback would outlive its cause AND its reason. Signed out → the note says
     *  to sign in → the user does → the retap of the same line would be served the
     *  cached null and keep telling them to sign in, right under an explanation
     *  section that just succeeded. */
    protected async _segment(
        text: string,
        { prevLines, nextLines } = this._neighborsOf(text)
    ): Promise<{ tokens: SaviToken[] | null; unavailable?: SaviAiUnavailable }> {
        const cacheKey = JSON.stringify([this._episodeId(), text, prevLines, nextLines]);
        const cached = this._segmentCache.get(cacheKey);
        if (cached !== undefined) {
            return { tokens: cached };
        }
        const res = await sendToBackground<SaviSegmentLineResponse>({
            command: 'savi-segment-line',
            lang: LANG,
            text,
            prevLines,
            nextLines,
            episodeId: this._episodeId(),
        });
        if (!res.ai || res.tokens.length === 0) {
            return { tokens: null, unavailable: res.unavailable };
        }
        if (this._segmentCache.size >= TOKENIZE_CACHE_MAX) {
            const oldest = this._segmentCache.keys().next().value;
            if (oldest !== undefined) this._segmentCache.delete(oldest);
        }
        this._segmentCache.set(cacheKey, res.tokens);
        return { tokens: res.tokens };
    }

    /** Focused professor-style explanation of a word in its sentence (cached).
     *  `explanation` is null when there is nothing to show; `unavailable` says why,
     *  so the panel can name the actual fix instead of blaming a provider.
     *
     *  ONLY successes are cached. Caching a failure would outlive its cause: the
     *  common one is "signed out", the panel then says to sign in, and the retap
     *  that should prove it worked would be served the cached null instead. */
    protected async _explainWord(
        text: string,
        term: string,
        reading?: string,
        offset?: number,
        { prevLines, nextLines } = this._neighborsOf(text)
    ): Promise<{ explanation: string | null; unavailable?: SaviAiUnavailable }> {
        if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0 || !text.startsWith(term, offset))) {
            return { explanation: null };
        }
        const cacheKey = JSON.stringify([this._episodeId(), term, text, reading, offset, prevLines, nextLines]);
        const cached = this._explainCache.get(cacheKey);
        if (cached !== undefined) {
            return { explanation: cached };
        }
        const res = await sendToBackground<SaviExplainWordResponse>({
            command: 'savi-explain-word',
            lang: LANG,
            term,
            reading,
            offsetUtf16: offset,
            text,
            prevLines,
            nextLines,
            episodeId: this._episodeId(),
        });
        const explanation = res.explanation ?? null;
        if (explanation === null) {
            return { explanation: null, unavailable: res.unavailable };
        }
        if (this._explainCache.size >= TOKENIZE_CACHE_MAX) {
            const oldest = this._explainCache.keys().next().value;
            if (oldest !== undefined) this._explainCache.delete(oldest);
        }
        this._explainCache.set(cacheKey, explanation);
        return { explanation };
    }

    /** Full kanji breakdown for a word's kanji (cached). Offline RTK/KANJIDIC data
     *  — empty on no-daemon/error. */
    protected async _lookupKanji(term: string): Promise<SaviKanjiFull[]> {
        const cached = this._kanjiCache.get(term);
        if (cached !== undefined) {
            return cached;
        }
        const res = await sendToBackground<SaviKanjiResponse>({ command: 'savi-kanji', lang: LANG, term });
        const kanji = res.kanji ?? [];
        if (this._kanjiCache.size >= TOKENIZE_CACHE_MAX) {
            const oldest = this._kanjiCache.keys().next().value;
            if (oldest !== undefined) this._kanjiCache.delete(oldest);
        }
        this._kanjiCache.set(term, kanji);
        return kanji;
    }

    /** The ±2 subtitle lines around `text` (best-effort), for segmentation context. */
    protected _neighborsOf(text: string): { prevLines: string[]; nextLines: string[] } {
        const subs = this._subtitleProvider().filter((s) => (s.track ?? 0) === 0);
        const now = (this._videoProvider()?.currentTime ?? NaN) * 1000;
        // In normal playback only parse markup in the current cue and its
        // neighbors. An unambiguous off-clock lookup can still use its context.
        const active = subs.flatMap((s, i) =>
            s.start <= now && now < s.end && cueBaseText(s.text).trimEnd() === text ? [i] : []
        );
        const candidates = active.length
            ? active
            : subs.flatMap((s, i) => (cueBaseText(s.text).trimEnd() === text ? [i] : []));
        if (candidates.length !== 1) {
            return { prevLines: [], nextLines: [] };
        }
        const idx = candidates[0];
        return {
            prevLines: subs.slice(Math.max(0, idx - 2), idx).map((s) => cueBaseText(s.text)),
            nextLines: subs.slice(idx + 1, idx + 3).map((s) => cueBaseText(s.text)),
        };
    }

    // The capture sidecar strips subtitle tags but keeps the original readings
    // and entity spellings. DOM-only glosses are absent from that recording.
    protected _captureText(text: string, at: number) {
        // Untimed platforms have no video clock, and generating their cue
        // lists for every pointer move is expensive.
        if (!Number.isFinite(at)) return { lineText: text, current: (when: number) => !Number.isFinite(when) };
        const rows = this._subtitleProvider();
        const matches = matchingCues(rows, text, at);
        if (matches.length !== 1) {
            return { lineText: matches.length ? undefined : text, current: (when: number) => when === at };
        }
        const row = matches[0];
        const { text: source, start, end } = row;
        const lineText =
            source
                .replace(/<[^>]*>|\{[^}]*\}/g, '')
                .replace(/\s+/g, ' ')
                .trim() || text;
        // Moving within one word can generate a mouse event on every frame.
        // Recheck the match if any other primary line may have joined it.
        let until = end;
        for (const cue of rows) {
            if ((cue.track ?? 0) === 0 && cue.start > at && cue.start < until) until = cue.start;
        }
        const index = rows.indexOf(row);
        const current = (when: number) =>
            when >= at &&
            when < until &&
            this._subtitleProvider()[index] === row &&
            row.text === source &&
            row.start === start &&
            row.end === end;
        return { lineText, current };
    }

    /** Mine the hovered line + word into Anki. The daemon derives the episode
     *  from the same platform-stable id the capture used, clips the line's
     *  audio, and writes the note. Feedback lives on the button itself so the
     *  popup stays put. */
    protected async _mine(
        text: string,
        token: SaviToken,
        term: string,
        button: HTMLButtonElement,
        lineText: string | undefined
    ) {
        if (lineText === undefined) {
            this._toast('Subtitles overlap. Select the word again when only one line is showing.', 'warn');
            return;
        }
        if (button.disabled || button.dataset.saviMined === 'true') {
            return; // mine in flight or already added — don't double-fire
        }
        // Collection, not failed recall: a mined word must never lapse its own
        // card. Retracted here rather than on success, because the INTENT is
        // what distinguishes the gesture — a mine that fails on a daemon error
        // was still not a lookup.
        this._onRetract?.(text, token.text);
        button.disabled = true;
        button.textContent = 'Adding…';
        try {
            const episodeId = this._episodeId();
            if (episodeId === undefined) {
                button.textContent = 'Not ready';
                return;
            }
            // Make sure the daemon has the whole-episode transcript (once per
            // episode) so the card's scene-level context gets an episode gist,
            // even on an episode the user never recorded. Best-effort, awaited so
            // the FIRST mine of an episode already benefits.
            await this._maybeSendTranscript(episodeId);
            const imageBase64 = await this._captureScreenshot();
            const res = await sendToBackground<SaviMineLineResponse>({
                command: 'savi-mine-line',
                episodeId,
                lineText,
                surface: token.text,
                term,
                reading: token.reading,
                imageBase64,
            });
            if (res.ok) {
                button.dataset.saviMined = 'true';
                // Two pieces can silently miss and leave a thinner card: the line's
                // audio (mined at the bleeding edge of a live recording, before its
                // audio is captured) and the AI enrichment — pitch, meaning, and the
                // in-context lenses (every provider failed, or none configured, so the
                // card falls back to dictionary-only). Call either out explicitly so
                // the user knows to re-mine. `enriched === false` is a strict check:
                // an older daemon omits the field, so we don't cry wolf.
                const gaps: string[] = [];
                if (!res.hadAudio) gaps.push('no audio');
                if (res.enriched === false) gaps.push('no AI details');
                const degraded = gaps.length > 0;
                const suffix = degraded ? ` (${gaps.join(', ')})` : '';
                button.textContent = `✓ Added${suffix}`;
                button.style.background = degraded ? '#b8860b' : '#3fb950';
                button.style.color = '#fff';
                // The mine can take seconds (AI enrichment), by which point the
                // cursor has often moved on and the popup closed — so confirm with
                // a standalone toast that doesn't depend on the button still showing.
                // Amber when something's missing, so the gap is noticed.
                this._toast(`✓ Added to Anki${suffix}`, degraded ? 'warn' : 'success');
            } else {
                button.disabled = false;
                noteProblem('save');
                const msg = friendlySaviError(res.errorMessage);
                button.textContent = msg;
                this._toast(`✗ ${msg}`, 'error');
            }
        } catch (e) {
            button.disabled = false;
            noteProblem('save');
            button.textContent = 'Failed — click to retry';
            this._toast('✗ Couldn’t reach savi — try again', 'error');
        }
    }

    /** Send the episode's FULL subtitle track to the daemon once per episode, so
     *  the card's scene-level context can draw on a whole-episode gist — even on
     *  an episode the user only hover-mines and never records. Best-effort: a
     *  failure (or subtitles not yet loaded) leaves it to retry on the next mine,
     *  and never blocks mining. */
    protected async _maybeSendTranscript(episodeId: string): Promise<void> {
        if (this._transcriptSentFor.has(episodeId)) {
            return;
        }
        const subtitles = this._subtitleProvider();
        if (subtitles.length === 0) {
            return; // track not loaded yet — try again on the next mine
        }
        this._transcriptSentFor.add(episodeId); // optimistic — avoid duplicate uploads
        try {
            await sendToBackground<SaviEpisodeTranscriptResponse>({
                command: 'savi-episode-transcript',
                episodeId,
                subtitles: serializeToSrt(subtitles),
                subtitleFormat: 'srt',
            });
        } catch (e) {
            this._transcriptSentFor.delete(episodeId); // let a later mine retry
        }
    }

    /** A base64 JPEG of the current video frame cropped to the player, or
     *  undefined when there's no video or capture fails — the screenshot is a
     *  bonus, never a blocker for the mine. */
    private async _captureScreenshot(): Promise<string | undefined> {
        const video = this._videoProvider();
        if (!video) return undefined;
        const rect = video.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) return undefined;
        // Hide savi's own overlays (popup, highlight, bridge) so they're not in
        // the captured frame, and wait a paint before the background grabs it.
        const restore = this._hideForCapture();
        try {
            await new Promise((r) => requestAnimationFrame(() => r(null)));
            const res = await sendToBackground<SaviCaptureFrameResponse>({ command: 'savi-capture-frame' });
            if (!res?.dataUrl) return undefined;
            const cropped = await cropAndResize(
                SHOT_MAX_WIDTH,
                0,
                { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
                res.dataUrl
            );
            return cropped.substring(cropped.indexOf(',') + 1); // strip the data: prefix
        } catch (e) {
            return undefined;
        } finally {
            restore();
        }
    }

    /** Hide the popup / highlight / bridge for a clean screenshot; returns a
     *  restore fn. Uses `visibility` (no reflow) so positions are preserved. */
    private _hideForCapture(): () => void {
        const els = [this._popup, ...this._highlights, this._bridge].filter((e): e is HTMLDivElement => e !== null);
        const prev = els.map((e) => e.style.visibility);
        els.forEach((e) => {
            e.style.visibility = 'hidden';
        });
        return () => els.forEach((e, i) => (e.style.visibility = prev[i] ?? ''));
    }

    /** A standalone success/error toast, independent of the hover popup, so the
     *  mine result is visible even after the cursor moved on and the popup closed.
     *  Green for success, red for failure; auto-dismisses (errors linger longer). */
    protected _toast(message: string, kind: 'success' | 'warn' | 'error') {
        const el = this._ensureToast();
        el.textContent = message;
        const [bg, border] =
            kind === 'success'
                ? ['#1f7a33', '#3fb950']
                : kind === 'warn'
                  ? ['#7a5b16', '#d9a441']
                  : ['#b3261e', '#f85149'];
        el.style.background = bg;
        el.style.borderColor = border;
        el.style.opacity = '1';
        el.style.transform = 'translateX(-50%) translateY(0)';
        if (this._toastTimer !== null) {
            clearTimeout(this._toastTimer);
        }
        // Success auto-dismisses quickly; warn/error linger so they get noticed.
        this._toastTimer = window.setTimeout(
            () => {
                el.style.opacity = '0';
                el.style.transform = 'translateX(-50%) translateY(-8px)';
            },
            kind === 'success' ? 2600 : 4200
        );
    }

    private _ensureToast(): HTMLDivElement {
        if (this._toastEl) {
            this._host(this._toastEl, TOAST_KEEP);
            return this._toastEl;
        }
        const el = document.createElement('div');
        el.className = 'savi-toast';
        Object.assign(el.style, {
            position: 'fixed',
            left: '50%',
            top: '48px',
            transform: 'translateX(-50%) translateY(-8px)',
            zIndex: '2147483647',
            padding: '10px 16px',
            borderRadius: '10px',
            border: '1px solid',
            color: '#fff',
            font: '600 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
            boxShadow: '0 6px 24px rgba(0,0,0,0.45)',
            pointerEvents: 'none',
            opacity: '0',
            transition: 'opacity .18s ease, transform .18s ease',
            maxWidth: '80vw',
            textAlign: 'center',
        });
        this._toastEl = el;
        this._host(el, TOAST_KEEP);
        return el;
    }
}
