import type { SpotifyLine } from './spotify';
import type { SpotifyReadingSnapshot } from './spotify-reading';

export type Annotation = {
    cue: SpotifyLine;
    playbackCue?: SpotifyLine;
    native?: boolean;
    node?: Text;
    original?: string;
    normalized?: string;
    english?: HTMLElement;
};
type Translation = { state: 'pending' | 'ready' | 'failed'; text?: string };
export type TranslateLine = (
    text: string,
    sourceLang: string,
    targetLang: string,
    context: string
) => Promise<string | undefined>;
const TRANSLATION_CACHE_PREFIX = 'saviSpotifyTranslation:';

export function translationLanguageLabel(code: string): string {
    const normalized = code.trim();
    if (!normalized) return 'your language';
    try {
        return new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' }).of(normalized) ?? normalized;
    } catch {
        return normalized;
    }
}

export class SpotifyCueTranslations {
    constructor(
        private readonly snapshot: () => SpotifyReadingSnapshot,
        private readonly disposed: () => boolean,
        private readonly update: () => void,
        private readonly translate?: TranslateLine
    ) {}
    reset(s: SpotifyReadingSnapshot) {
        const scope = this.scope(s);
        if (scope !== this.translationScope) {
            this.translationScope = scope;
            this.translations.clear();
            this.translationRetryAt = 0;
        }
    }

    private translations = new Map<string, Translation>();
    private translationScope = '';
    private translationRunning = 0;
    private translationRetryAt = 0;
    private scope(s: SpotifyReadingSnapshot) {
        return JSON.stringify([
            s.account,
            s.playback.identity?.id,
            s.lang,
            s.sourceLang ?? s.lang,
            s.nativeLanguage,
            s.translationEnabled === true,
            s.visible,
        ]);
    }
    private translationKey(cue: SpotifyLine, s = this.snapshot()) {
        const index = s.lines.indexOf(cue);
        if (index < 0) return JSON.stringify([cue.text]);
        return JSON.stringify([cue.text, s.lines[index - 1]?.text, s.lines[index + 1]?.text]);
    }
    translationFor(cue: SpotifyLine): string | undefined {
        const s = this.snapshot();
        if (this.disposed() || !s.visible || !s.translationEnabled || this.scope(s) !== this.translationScope)
            return undefined;
        return this.translations.get(this.translationKey(cue, s))?.text;
    }
    updateEnglish(
        s: SpotifyReadingSnapshot,
        captionEnglish: HTMLElement,
        annotations: Map<HTMLElement, Annotation>,
        active: SpotifyLine | undefined,
        visible: (element: HTMLElement) => boolean
    ) {
        const targetLang = s.nativeLanguage?.trim() ?? '';
        const sourceLang = (s.sourceLang ?? s.lang).trim();
        const enabled =
            this.translate !== undefined &&
            s.translationEnabled === true &&
            targetLang.length > 0 &&
            targetLang.split('-')[0] !== sourceLang.split('-')[0];
        captionEnglish.hidden = !enabled;
        for (const [element, info] of annotations) {
            if (!enabled) {
                info.english?.remove();
                info.english = undefined;
            } else if (!info.english) {
                info.english = document.createElement('span');
                info.english.dataset.saviSpotifyTranslation = '';
                element.after(info.english);
            }
            if (info.english) info.english.lang = targetLang;
        }
        if (!enabled || !this.translate) return;
        captionEnglish.lang = targetLang;
        const language = translationLanguageLabel(targetLang);
        const label = (cue?: SpotifyLine) => {
            if (!cue) return '';
            if (!s.account) return `Sign in to Savi for ${language} subtitles.`;
            const result = this.translations.get(this.translationKey(cue, s));
            if (result?.text) return result.text;
            return this.translationRetryAt > Date.now()
                ? `${language} translation unavailable. Retrying shortly…`
                : `Translating to ${language}…`;
        };
        const render = (element: HTMLElement, cue?: SpotifyLine) => {
            const text = label(cue);
            if (element.textContent !== text) element.textContent = text;
        };
        for (const info of annotations.values()) if (info.english) render(info.english, info.cue);
        render(captionEnglish, active);
        if (!s.account || !s.playback.identity || !s.visible || !s.lang || this.translationRetryAt > Date.now()) return;
        const current = active ? s.lines.indexOf(active) : 0;
        const priority = Array.from(
            new Set([
                current >= 0 ? active : undefined,
                ...Array.from(annotations)
                    .filter(([el]) => visible(el))
                    .map(([, info]) => info.cue),
                ...s.lines.slice(Math.max(0, current), Math.max(0, current) + 4),
            ])
        );
        for (const cue of priority) {
            if (this.translationRunning >= 2) break;
            if (!cue) continue;
            const key = this.translationKey(cue, s);
            const cached = this.translations.get(key);
            if (cached && cached.state !== 'failed') continue;
            const index = s.lines.indexOf(cue);
            const context =
                index < 0
                    ? cue.text
                    : s.lines
                          .slice(Math.max(0, index - 1), index + 2)
                          .map((l) => l.text)
                          .join('\n')
                          .slice(0, 8000);
            const scope = this.translationScope;
            const pending: Translation = { state: 'pending' };
            this.translations.set(key, pending);
            // Opting back in or returning to a track can recreate the same scope.
            // A response belongs only to the request that filled this slot.
            const currentRequest = () => {
                if (this.disposed() || this.translations.get(key) !== pending) return false;
                const now = this.snapshot();
                if (scope !== this.translationScope || scope !== this.scope(now)) return false;
                // An import can replace the transcript without changing the item.
                if (index < 0) return Array.from(annotations.values()).some((info) => info.cue === cue);
                const line = now.lines[index];
                return !!line && this.translationKey(line, now) === key;
            };
            this.translationRunning++;
            const persistentKey = TRANSLATION_CACHE_PREFIX + JSON.stringify([scope, key]);
            void this._translateOrLoad(persistentKey, cue.text, sourceLang, targetLang, context, currentRequest)
                .then((text) => {
                    if (!currentRequest()) return;
                    if (typeof text !== 'string' || !text.trim() || text.length > 12000)
                        throw Error('Translation unavailable');
                    this.translations.set(key, { state: 'ready', text: text.trim() });
                })
                .catch(() => {
                    if (!currentRequest()) return;
                    this.translations.set(key, { state: 'failed' });
                    this.translationRetryAt = Date.now() + 30000;
                })
                .finally(() => {
                    if (this.translations.get(key) === pending) this.translations.delete(key);
                    this.translationRunning--;
                    if (!this.disposed()) this.update();
                });
        }
    }
    private async _translateOrLoad(
        persistentKey: string,
        text: string,
        sourceLang: string,
        targetLang: string,
        context: string,
        currentRequest: () => boolean
    ): Promise<string | undefined> {
        try {
            if (typeof browser !== 'undefined') {
                const stored = (await browser.storage.local.get(persistentKey))[persistentKey] as
                    | { text?: unknown }
                    | undefined;
                if (typeof stored?.text === 'string' && stored.text.trim() && stored.text.length <= 12000) {
                    return stored.text;
                }
            }
        } catch {
            // Storage is an optimization; translation can continue without it.
        }
        if (!currentRequest()) return;
        const translated = await this.translate?.(text, sourceLang, targetLang, context);
        if (!currentRequest()) return;
        if (typeof translated === 'string' && translated.trim() && translated.length <= 12000) {
            try {
                if (typeof browser !== 'undefined') {
                    await browser.storage.local.set({ [persistentKey]: { text: translated.trim(), at: Date.now() } });
                }
            } catch {
                // Keep the in-memory result when storage is unavailable/full.
            }
        }
        return translated;
    }
}
