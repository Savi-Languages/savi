import { PauseOnHoverMode } from '@/lib/settings';
import { SaviHoverDictionary } from '../lookup/hover-dict';
import {
    cleanProviderText,
    readSpotifyTranscriptEntries,
    spotifyIdentity,
    type SpotifyLine,
    type SpotifyPlayback,
    type SpotifyMedia,
} from './spotify';
import { SpotifyCueTranslations, type Annotation, type TranslateLine } from './spotify-cue-translations';
export { translationLanguageLabel } from './spotify-cue-translations';

export interface SpotifyReadingSnapshot {
    playback: SpotifyPlayback;
    lines: SpotifyLine[];
    lang: string;
    visible: boolean;
    pauseOnHoverMode: PauseOnHoverMode;
    account?: string;
    sourceLang?: string;
    translationEnabled?: boolean;
    nativeLanguage?: string;
}
const nativeSelector =
    '#transcript-panel[role="tabpanel"] [data-encore-id="text"][dir="auto"], [data-testid="transcript-segment"], [data-testid="transcript-line"], [data-testid="lyrics-line"]';

/** Element bounds include Spotify's full-width rows and padding. Range fragments
 * follow the rendered text across wraps; separate runs exclude whitespace. */
export function pointOnSpotifyText(element: HTMLElement, x: number, y: number): boolean {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const match of (node.textContent ?? '').matchAll(/\S+/gu)) {
            range.setStart(node, match.index!);
            range.setEnd(node, match.index! + match[0].length);
            for (const rect of Array.from(range.getClientRects())) {
                if (x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) return true;
            }
        }
    }
    return false;
}

export class SpotifyReadingSurface {
    private captions = document.createElement('div');
    private caption = document.createElement('span');
    private captionEnglish = document.createElement('span');
    private back = document.createElement('button');
    private style = document.createElement('style');
    private annotations = new Map<HTMLElement, Annotation>();
    private lyricOwners = new WeakMap<HTMLElement, { id: string; text: string }>();
    private dictionary: SaviHoverDictionary;
    private id?: string;
    private active?: SpotifyLine;
    private pointed?: HTMLElement;
    private pointer?: { x: number; y: number };
    private held = false;
    private browsing = false;
    private paused?: { id: string; media: SpotifyMedia; position: number };
    private disposed = false;
    private dictionaryStarted = false;
    private nativeWasVisible = false;

    private cueTranslations: SpotifyCueTranslations;

    constructor(
        private snapshot: () => SpotifyReadingSnapshot,
        private select: (cue: SpotifyLine) => void,
        translate?: TranslateLine
    ) {
        this.cueTranslations = new SpotifyCueTranslations(
            () => this.snapshot(),
            () => this.disposed,
            () => this.update(),
            translate?.bind(this)
        );
        this.dictionary = new SaviHoverDictionary(
            () => null,
            () =>
                this.snapshot()
                    .lines.filter((l) => l.timing === 'timed')
                    .map((l) => ({ text: l.text, start: l.start!, end: l.end!, track: 0 })),
            undefined,
            undefined,
            undefined,
            {
                resolveLine: (target, x, y) => this.resolveLine(target, x, y),
                episodeId: () => this.snapshot().playback.identity?.id,
                // The shared panel handles its own pause/resume; SpotifyMedia
                // validates the Now Playing identity again in the MAIN world.
                playback: () => (this.snapshot().playback.local ? (this.snapshot().playback.media ?? null) : null),
            }
        );
    }
    start() {
        this.captions.dataset.saviSpotifyCaptions = '';
        this.captions.setAttribute('aria-label', 'Savi current caption');
        this.caption.dataset.saviSpotifyCaption = '';
        this.caption.title = 'Hover a word for its meaning. Click for details.';
        this.captionEnglish.dataset.saviSpotifyTranslation = '';
        this.captionEnglish.hidden = true;
        this.captions.append(this.caption, this.captionEnglish);
        this.back.type = 'button';
        this.back.dataset.saviSpotifyFollow = '';
        this.back.textContent = 'Back to current line';
        this.back.hidden = true;
        this.back.onclick = () => {
            this.browsing = false;
            this.active = undefined;
            this.update();
        };
        this.style.textContent = `
            [data-savi-spotify-line]{cursor:text!important}
            [data-savi-spotify-line]:not([data-testid="lyrics-line"]){font-size:18px!important;line-height:1.65!important}
            [data-savi-spotify-line][data-savi-current="true"]{color:#b7f7ce!important;background:#1d5036!important;border-radius:6px;box-shadow:0 0 0 5px #1d5036}
            [data-savi-spotify-captions]{position:fixed;z-index:2147483490;left:50%;transform:translateX(-50%);bottom:108px;width:max-content;max-width:min(760px,calc(100vw - 210px));padding:12px 20px;background:#121a18f5;color:#f5faf7;border:1px solid #ffffff24;border-radius:12px;box-shadow:0 6px 24px #0007;font:500 clamp(20px,2.2vw,28px)/1.6 system-ui;text-align:center;max-height:28vh;overflow:auto;white-space:pre-wrap}
            [data-savi-spotify-caption]{cursor:text}
            [data-savi-spotify-line]:has(+[data-savi-spotify-translation]){padding-bottom:0!important;margin-bottom:0!important}
            [data-savi-spotify-translation]{display:block;font:400 16px/1.5 system-ui;color:#adbdb5;white-space:pre-wrap;margin:6px 0 12px;cursor:default}
            [data-savi-spotify-captions] [data-savi-spotify-translation]{font-size:19px;margin:5px 0 0}
            [data-savi-spotify-translation][hidden]{display:none!important}
            [data-savi-spotify-follow]{position:fixed;bottom:106px;left:50%;transform:translateX(-50%);z-index:2147483500;border:1px solid #ffffff40;border-radius:24px;padding:10px 18px;background:#183d2a;color:#eaffef;font:14px system-ui;cursor:pointer}
            [data-savi-spotify-captions][hidden],[data-savi-spotify-follow][hidden]{display:none!important}
            @media(max-width:600px){[data-savi-spotify-captions]{max-width:calc(100vw - 32px);bottom:150px;font-size:21px}}
        `;
        document.head.append(this.style);
        document.body.append(this.captions, this.back);
        document.addEventListener('mousemove', this.onMove, true);
        document.addEventListener('pointerdown', this.onUserControl, true);
        document.addEventListener('keydown', this.onUserControl, true);
        document.addEventListener('wheel', this.onBrowse, { capture: true, passive: true });
        document.addEventListener('touchmove', this.onBrowse, { capture: true, passive: true });
        window.addEventListener('blur', this.onBlur);
    }
    stop() {
        if (this.disposed) return;
        this.disposed = true;
        this.dictionary.stop();
        this.paused = undefined;
        this.restore();
        this.captions.remove();
        this.back.remove();
        this.style.remove();
        document.removeEventListener('mousemove', this.onMove, true);
        document.removeEventListener('pointerdown', this.onUserControl, true);
        document.removeEventListener('keydown', this.onUserControl, true);
        document.removeEventListener('wheel', this.onBrowse, true);
        document.removeEventListener('touchmove', this.onBrowse, true);
        window.removeEventListener('blur', this.onBlur);
    }
    private resolveLine(target: EventTarget | null, x: number, y: number): HTMLElement | null {
        if (!this.snapshot().visible || this.snapshot().lang.split('-')[0] !== 'ja') return null;
        const el =
            target instanceof Element
                ? target.closest<HTMLElement>('[data-savi-spotify-line],[data-savi-spotify-caption]')
                : null;
        if (!el || (el !== this.caption && !this.annotations.has(el)) || (el === this.caption && this.captions.hidden))
            return null;
        return pointOnSpotifyText(el, x, y) ? el : null;
    }
    private restore(el?: HTMLElement) {
        for (const [node, info] of this.annotations) {
            if (el && el !== node) continue;
            if (info.node && info.node.textContent === info.normalized) info.node.textContent = info.original!;
            node.removeAttribute('data-savi-spotify-line');
            node.removeAttribute('data-savi-current');
            info.english?.remove();
            this.annotations.delete(node);
        }
    }
    private visible(el: HTMLElement): boolean {
        const rect = el.getBoundingClientRect();
        if (
            rect.width <= 0 ||
            rect.height <= 0 ||
            rect.bottom <= 0 ||
            rect.top >= innerHeight ||
            rect.right <= 0 ||
            rect.left >= innerWidth
        )
            return false;
        for (let p: HTMLElement | null = el; p; p = p.parentElement) {
            const css = getComputedStyle(p);
            if (
                p.hidden ||
                p.getAttribute('aria-hidden') === 'true' ||
                css.display === 'none' ||
                css.visibility === 'hidden'
            )
                return false;
            if (/(auto|scroll|hidden|clip)/.test(css.overflowY)) {
                const r = p.getBoundingClientRect();
                if (rect.bottom <= r.top || rect.top >= r.bottom) return false;
            }
        }
        return true;
    }
    update(pageUrl = location.href) {
        if (this.disposed) return;
        const s = this.snapshot(),
            id = s.playback.identity?.id;
        this.cueTranslations.reset(s);
        if (id !== this.id) {
            this.dictionary.stop();
            this.dictionaryStarted = false;
            this.restore();
            this.paused = undefined;
            this.held = false;
            this.pointed = undefined;
            this.active = undefined;
            this.browsing = false;
            this.id = id;
        }
        if (!s.visible || !id) {
            this.dictionary.stop();
            this.dictionaryStarted = false;
            this.restore();
            this.captions.hidden = true;
            this.back.hidden = true;
            this.release();
            this.pointed = undefined;
            this.held = false;
            return;
        }
        if (this.dictionaryStarted && s.lang.split('-')[0] !== 'ja') {
            this.dictionary.stop();
            this.dictionaryStarted = false;
        }
        if (!this.dictionaryStarted && s.lang.split('-')[0] === 'ja') {
            this.dictionary.start();
            this.dictionaryStarted = true;
        }
        const cue = s.lines.find(
            (l) =>
                l.timing === 'timed' &&
                s.playback.positionMs !== undefined &&
                l.start! <= s.playback.positionMs &&
                s.playback.positionMs < l.end!
        );
        const candidates = Array.from(document.querySelectorAll<HTMLElement>(nativeSelector)).filter((el) => {
            // Episode transcript belongs to the page. Lyrics belong to Now Playing.
            if (!el.matches('[data-testid="lyrics-line"]')) return spotifyIdentity(pageUrl)?.id === id;
            if (s.playback.identity?.kind !== 'track') return false;
            // Now Playing can change before the old lyrics are replaced.
            const text = cleanProviderText(el.textContent ?? '', s.lang);
            const previous = this.lyricOwners.get(el);
            if (previous?.text === text) return previous.id === id || cue?.text === text;
            this.lyricOwners.set(el, { id, text });
            return true;
        });
        for (const [el, info] of this.annotations) {
            if (
                !candidates.includes(el) ||
                (!info.native && !s.lines.includes(info.cue)) ||
                cleanProviderText(el.textContent ?? '', s.lang) !== info.cue.text
            )
                this.restore(el);
        }
        // Sequential matching keeps repeated short phrases aligned. A virtualized
        // excerpt cannot disambiguate repeated text without provider timestamps.
        const nativeCounts = new Map<string, number>();
        const providerIndices = new Map<string, number[]>();
        s.lines.forEach((line, index) => {
            const indices = providerIndices.get(line.text) ?? [];
            indices.push(index);
            providerIndices.set(line.text, indices);
        });
        for (const el of candidates) {
            const text = cleanProviderText(el.textContent ?? '', s.lang);
            nativeCounts.set(text, (nativeCounts.get(text) ?? 0) + 1);
        }
        // Native timestamps apply to groups. Keep paragraph lookup/translation
        // separate, but highlight and scroll the paragraphs belonging to that group.
        const timedKey = (line: SpotifyLine) => JSON.stringify([line.start, line.end, line.text]);
        const timedLines = new Map(
            s.lines.filter((line) => line.timing === 'timed').map((line) => [timedKey(line), line])
        );
        const nativePlayback = new Map<Element, SpotifyLine>();
        if (spotifyIdentity(pageUrl)?.id === id) {
            for (const entry of readSpotifyTranscriptEntries(document)) {
                const line = timedLines.get(timedKey(entry.line));
                if (line) for (const el of entry.elements) nativePlayback.set(el, line);
            }
        }
        let after = 0;
        for (const el of candidates) {
            const text = cleanProviderText(el.textContent ?? '', s.lang);
            const indices = providerIndices.get(text) ?? [];
            const occurrences = indices.length;
            if (!text) continue;
            const ambiguous = occurrences > 1 && occurrences !== nativeCounts.get(text);
            const index = ambiguous ? undefined : indices.find((i) => i >= after);
            if (index !== undefined) after = index + 1;
            const existing = this.annotations.get(el);
            // Native paragraphs can combine provider cues. They remain readable
            // and translatable without assigning an invented playback interval.
            const cue =
                index !== undefined
                    ? s.lines[index]
                    : existing?.native && existing.cue.text === text
                      ? existing.cue
                      : { text, timing: 'untimed' as const };
            if (existing && existing.node === el.firstChild && existing.node?.textContent === text) {
                existing.cue = cue;
                existing.playbackCue = nativePlayback.get(el);
                existing.native = index === undefined;
                if (existing.english?.previousSibling !== el && existing.english) el.after(existing.english);
                continue;
            }
            if (existing) this.restore(el);
            const info: Annotation = { cue, playbackCue: nativePlayback.get(el), native: index === undefined };
            if (el.childNodes.length === 1 && el.firstChild instanceof Text) {
                info.node = el.firstChild;
                info.original = info.node.textContent ?? '';
                info.normalized = text;
                info.node.textContent = text;
            }
            el.dataset.saviSpotifyLine = '';
            this.annotations.set(el, info);
        }
        const overPopup = !!this.pointer && this.dictionary.isOverHoverSurface(this.pointer.x, this.pointer.y);
        if (
            !this.pointed?.isConnected ||
            (this.pointed === this.caption && this.captions.hidden) ||
            (this.pointer && !pointOnSpotifyText(this.pointed, this.pointer.x, this.pointer.y))
        )
            this.pointed = undefined;
        this.held = !!this.pointed || overPopup;
        if (!this.held) this.release();
        if (
            this.paused &&
            (this.paused.id !== id ||
                this.paused.media !== s.playback.media ||
                Math.abs(this.paused.position - (s.playback.positionMs ?? this.paused.position)) > 1500)
        )
            this.paused = undefined;
        const nativeVisible = Array.from(this.annotations.keys()).some((el) => this.visible(el));
        const moved = cue !== this.active || (nativeVisible && !this.nativeWasVisible);
        this.nativeWasVisible = nativeVisible;
        // Keep the text under the pointer stable, even with hover-pause disabled.
        if (!this.held) {
            this.active = cue;
            for (const [el, info] of this.annotations)
                el.dataset.saviCurrent = String((info.playbackCue ?? info.cue) === cue);
            if (cue && moved && nativeVisible && !this.browsing) this.followNative(cue);
            if (this.caption.textContent !== (cue?.text ?? '')) this.caption.textContent = cue?.text ?? '';
        }
        this.captions.hidden = !this.active || (nativeVisible && this.pointed !== this.caption);
        this.cueTranslations.updateEnglish(s, this.captionEnglish, this.annotations, this.active, (element) =>
            this.visible(element)
        );
        this.back.hidden = !this.browsing || !nativeVisible || !cue;
        const player = document.querySelector<HTMLElement>('[data-testid="now-playing-bar"]');
        const top = player?.getBoundingClientRect().top;
        const bottom = top && top > 0 ? Math.max(100, innerHeight - top + 12) : 108;
        this.captions.style.bottom = `${bottom}px`;
        this.back.style.bottom = `${bottom}px`;
    }
    private followNative(cue: SpotifyLine) {
        const el = Array.from(this.annotations).find(([, info]) => (info.playbackCue ?? info.cue) === cue)?.[0];
        if (!el) return;
        // Scroll Spotify's internal pane, never the document or browser window.
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
            if (p.scrollHeight > p.clientHeight && /(auto|scroll)/.test(getComputedStyle(p).overflowY)) {
                const r = el.getBoundingClientRect(),
                    box = p.getBoundingClientRect();
                p.scrollTop += r.top - box.top - p.clientHeight / 2 + r.height / 2;
                break;
            }
        }
    }
    private onMove = (event: MouseEvent) => {
        this.pointer = { x: event.clientX, y: event.clientY };
        this.pointed = this.resolveLine(event.target, event.clientX, event.clientY) ?? undefined;
        this.held = !!this.pointed || this.dictionary.isOverHoverSurface(event.clientX, event.clientY);
        if (this.pointed) {
            const cue = this.pointed === this.caption ? this.active : this.annotations.get(this.pointed)?.cue;
            if (cue) this.select(cue);
            const s = this.snapshot(),
                p = s.playback;
            if (
                s.pauseOnHoverMode !== PauseOnHoverMode.disabled &&
                !this.paused &&
                p.local &&
                p.playing &&
                p.media &&
                !p.media.paused &&
                p.identity
            ) {
                this.paused = { id: p.identity.id, media: p.media, position: p.positionMs ?? 0 };
                p.media.pause();
            }
        } else if (!this.held) this.release();
    };
    private release() {
        const paused = this.paused;
        this.paused = undefined;
        if (!paused) return;
        const s = this.snapshot(),
            p = s.playback;
        if (
            s.pauseOnHoverMode === PauseOnHoverMode.inAndOut &&
            p.identity?.id === paused.id &&
            p.media === paused.media &&
            p.local &&
            p.media.paused &&
            Math.abs((p.positionMs ?? paused.position) - paused.position) < 1500
        )
            void p.media.play().catch(() => {});
    }
    private onUserControl = (event: Event) => {
        // A deliberate play/pause/seek supersedes our hover pause ownership.
        const playerControl =
            event.target instanceof Element && event.target.closest('[data-testid="now-playing-bar"],audio,video');
        const playbackKey = event instanceof KeyboardEvent && [' ', 'k', 'ArrowLeft', 'ArrowRight'].includes(event.key);
        if (playerControl || playbackKey) {
            this.paused = undefined;
            this.dictionary.cancelPlaybackResume();
        }
        if (
            event instanceof KeyboardEvent &&
            ['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)
        )
            this.onBrowse(event);
    };
    private onBrowse = (event: Event) => {
        if (
            event.target instanceof Element &&
            event.target.closest('#transcript-panel,[data-testid*="lyrics"],[data-testid*="transcript"]')
        )
            this.browsing = true;
    };
    private onBlur = () => {
        this.pointed = undefined;
        this.pointer = undefined;
        this.paused = undefined;
        this.held = false;
    };
    translationFor(cue: SpotifyLine): string | undefined {
        return this.cueTranslations.translationFor(cue);
    }
}
