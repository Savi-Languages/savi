import { SaviDictEntry, SaviToken } from '../../capture/daemon-client';
import {
    SaviCaptureFrameMessage,
    SaviCommand,
    SaviDictMessage,
    SaviEpisodeTranscriptMessage,
    SaviMineLineMessage,
    SaviSegmentLineMessage,
    SaviExplainWordMessage,
    SaviKanjiMessage,
    SaviTokenizeMessage,
} from '../../messages';

// The overlay that stacks subtitle lines (the target language AND its
// translation). We never tokenize this whole thing — we resolve the single
// line under the cursor below — but we use it to confirm a [data-track] span is
// actually a subtitle line. The overlay uses a DIFFERENT content class in
// fullscreen ('asbplayer-fullscreen-subtitles', see subtitle-controller's
// _elementOverlayParams) — both must match, or hover dies the moment the
// player goes fullscreen (it did).
/** The subtitle containers a line can live in. Exported so gloss-hover can
 *  ENUMERATE lines when hit-testing cannot find them (SV-44). */
export const SUBTITLE_CONTAINER = '.asbplayer-subtitles, .asbplayer-fullscreen-subtitles';
// The embedded dictionary is Japanese; lines without any Japanese (e.g. the
// English translation track) are skipped so we never box or tokenize them.
export const LANG = 'ja';
// Hiragana, katakana, CJK (+ Ext. A), compatibility ideographs, halfwidth kana.
export const JAPANESE = /[぀-ヿ㐀-䶿一-鿿豈-﫿ｦ-ﾟ]/;
export const SHOT_MAX_WIDTH = 960; // cap the mined card's screenshot width (height scales)
// Grace period before hiding once the cursor leaves the subtitle line, so the
// visible gap between the word and the popup can be crossed to click a button.
export const HIDE_GRACE_MS = 250;
export const TOKENIZE_CACHE_MAX = 64;
export const DICT_CACHE_MAX = 300;

/** The term to look up for a token: its dictionary form (lemma) when the
 *  analyzer supplied one — needed to un-inflect verbs/adjectives (続け → 続ける)
 *  — otherwise its surface. Crucial for the surface fallback: conjunctions,
 *  pronouns, and proper nouns (しかし, そこ, 東京) carry no lemma (they're not
 *  "reportable" content words for bucket coloring) but ARE in the dictionary,
 *  so looking up the surface defines them instead of silently skipping them. */
export function lookupTermFor(token: SaviToken): string {
    return token.lemma ?? token.text;
}

type SaviVideoMessage =
    | SaviTokenizeMessage
    | SaviSegmentLineMessage
    | SaviExplainWordMessage
    | SaviKanjiMessage
    | SaviDictMessage
    | SaviMineLineMessage
    | SaviEpisodeTranscriptMessage
    | SaviCaptureFrameMessage;

export const sendToBackground = <R>(message: SaviVideoMessage): Promise<R> => {
    const command: SaviCommand<SaviVideoMessage> = { sender: 'savi-video', message };
    return browser.runtime.sendMessage(command) as Promise<R>;
};

/** The single subtitle line under the event target — the inner text span when
 *  present (Yomitan rich-text path), else the per-track line span — NOT the
 *  container that stacks the line above its translation. Null off a subtitle.
 *  Exported so the Spanish gloss-hover module can reuse the same line detection. */
export function lineElement(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element)) {
        return null;
    }
    const text = target.closest('.asbplayer-subtitle-text');
    if (text instanceof HTMLElement) {
        return text;
    }
    const line = target.closest('[data-track]');
    if (line instanceof HTMLElement && line.closest(SUBTITLE_CONTAINER)) {
        return line;
    }
    return null;
}

export function caretRangeFromPoint(x: number, y: number): Range | null {
    const doc = document as unknown as {
        caretRangeFromPoint?: (x: number, y: number) => Range | null;
        caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    };
    if (typeof doc.caretRangeFromPoint === 'function') {
        return doc.caretRangeFromPoint(x, y);
    }
    if (typeof doc.caretPositionFromPoint === 'function') {
        const pos = doc.caretPositionFromPoint(x, y);
        if (!pos) return null;
        const range = document.createRange();
        range.setStart(pos.offsetNode, pos.offset);
        return range;
    }
    return null;
}

/** Attaches a hover handler over subtitle text: boxes the word under the
 *  cursor and shows a daemon-backed dictionary popup for it. */
/** How the tap panel pauses and resumes the video. Raw `video.pause()` /
 *  `play()` is NOT it on Netflix: the player owns the element there, and the
 *  binding routes both through the page script (`asbplayer-netflix-pause` /
 *  `-play`) — asbplayer's own play/pause and gloss-hover's hold-the-line both
 *  go through that pair for the same reason. */
export interface SaviPlaybackControl {
    pauseAlreadyOwned?(): boolean;
    pause(): void;
    play(): void;
}

/** The headline label of a dictionary result — the first gloss of the first
 *  sense (what the popup shows most prominently). '' when there's none (a
 *  kanji-only result still teaches, but there is no label to persist). */
export const firstDictGloss = (entries: SaviDictEntry[]): string => entries[0]?.senses?.[0]?.glosses?.[0] ?? '';

export interface SaviHoverAdapter {
    resolveLine(target: EventTarget | null, x: number, y: number): HTMLElement | null;
    episodeId(): string | undefined;
    playback(): Pick<HTMLMediaElement, 'paused' | 'pause' | 'play'> | null;
}
