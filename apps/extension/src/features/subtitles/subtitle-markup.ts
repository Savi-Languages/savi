import { IndexedSubtitleModel } from '@/lib';
import {
    DictionaryTrack,
    SubtitleSettings,
    TextSubtitleSettings,
    allTextSubtitleSettings,
    tokenAnnotationStyleValues,
} from '@/lib/settings';
import { renderRichTextOntoSubtitles, getAnnotationsHtml } from '@/lib/subtitle-annotations';
import { arrayEquals, computeStyleString } from '@/lib/util';
import { GlossProvider } from '@/savi/lookup/gloss';

// savi: a cue gets the "target language" treatment — bold + character spacing,
// so it stands out from the lighter native-language line — when its text
// contains Japanese. Appended to the cue's inline style; inline !important wins
// over the settings-derived weight, and the native (English) line is left
// normal. Content-based, so it doesn't depend on which track is which.
const HAS_JAPANESE = /[぀-ヿ㐀-鿿ｦ-ﾟ]/;
// The bigger/bold Japanese box is taller than the base line-height's leading,
// so its own wrapped lines overlapped — give the Japanese cue a roomier
// line-height too. line-height is set inline here (not in CSS) so the English
// line keeps the tighter base spacing.
const saviSubtitleStyle = (text: string): string =>
    HAS_JAPANESE.test(text)
        ? 'font-size:32px !important;font-weight:700 !important;' +
          'letter-spacing:0.08em !important;line-height:1.6 !important;'
        : '';

export class SubtitleMarkup {
    private subtitleSettings?: SubtitleSettings;
    private subtitleStyles?: string[];
    private subtitleClasses?: string[];

    constructor(
        private readonly video: () => HTMLMediaElement,
        private readonly dictionarySettings: () => DictionaryTrack[] | undefined,
        private readonly gloss: () => GlossProvider | undefined
    ) {}

    settingsChanged(settings: SubtitleSettings) {
        const styles = this._computeStyles(settings);
        const classes = this._computeClasses(settings);
        if (
            this.subtitleStyles === undefined ||
            !arrayEquals(styles, this.subtitleStyles, (a, b) => a === b) ||
            this.subtitleClasses === undefined ||
            !arrayEquals(classes, this.subtitleClasses, (a, b) => a === b)
        ) {
            this.subtitleStyles = styles;
            this.subtitleClasses = classes;
            return true;
        }
        return false;
    }

    setImageSettings(settings: SubtitleSettings) {
        this.subtitleSettings = settings;
    }

    private _computeStyles(settings: SubtitleSettings) {
        return allTextSubtitleSettings(settings).map((s, track) => {
            const dt = this.dictionarySettings()?.[track];
            const annotationStyleValues = tokenAnnotationStyleValues(dt?.dictionaryTokenAnnotationConfig.video);
            return computeStyleString(s, annotationStyleValues);
        });
    }

    private _computeClasses(settings: SubtitleSettings) {
        return allTextSubtitleSettings(settings).map((s) => this._computeClassesForTrack(s));
    }

    private _computeClassesForTrack(settings: TextSubtitleSettings) {
        return settings.subtitleBlur ? 'asbplayer-subtitles-blurred' : '';
    }

    buildSubtitlesHtml(subtitles: IndexedSubtitleModel[]) {
        const buffer = renderRichTextOntoSubtitles(subtitles, 'video', this.dictionarySettings());

        return subtitles.map((subtitle) => {
            const rendered = buffer.get(subtitle.index);
            return {
                html: () => {
                    if (subtitle.textImage) {
                        const className = this.subtitleClasses?.[subtitle.track] ?? '';
                        const imageScale =
                            ((this.subtitleSettings?.imageBasedSubtitleScaleFactor ?? 1) *
                                this.video().getBoundingClientRect().width) /
                            subtitle.textImage.screen.width;
                        const width = imageScale * subtitle.textImage.image.width;

                        return `
                            <div data-track="${
                                subtitle.track ?? 0
                            }" style="max-width:${width}px;margin:auto;" class="${className}"}">
                                <img
                                    style="width:100%;"
                                    alt="subtitle"
                                    src="${subtitle.textImage.dataUrl}"
                                />
                            </div>
                        `;
                    } else {
                        return this.buildTextHtml(
                            subtitle.text,
                            subtitle.track,
                            rendered?.richText,
                            rendered?.richTextOnHover
                        );
                    }
                },
                key: String(subtitle.index),
            };
        });
    }

    buildTextHtml(text: string, track?: number, richText?: string, richTextOnHover?: string, glossable = true) {
        // savi glossing (SV-12/13): the gloss-ruby HTML for this line takes the
        // richText slot (Spanish tracks have no Yomitan richText anyway). Undefined
        // until the async translations land — then a re-render picks it up. Kicks
        // off the translate work as a side effect of the lookup. `glossable=false`
        // for NON-subtitle text rendered with this builder (the notification
        // banner) — file names must not be sent to the translator.
        const glossHtml = glossable ? this.gloss()?.glossHtmlFor(text, track) : undefined;
        const effectiveRichText = glossHtml ?? richText;
        // Keep savi's per-text subtitle style; adopt upstream's annotation HTML (which
        // supersedes savi's manual hover-rich spans and adds richTextOnHover).
        const styles = `${this._subtitleStyles(track)};${saviSubtitleStyle(text)}`;
        const className = this._subtitleClasses(track);
        const annotations = getAnnotationsHtml(text, effectiveRichText, richTextOnHover);
        return `<span data-track="${track ?? 0}" class="${className}" style="${styles}">${annotations}</span>`;
    }

    private _subtitleClasses(track?: number) {
        if (track === undefined || this.subtitleClasses === undefined) {
            return '';
        }

        return this.subtitleClasses[track] ?? this.subtitleClasses;
    }

    private _subtitleStyles(track?: number) {
        if (this.subtitleStyles === undefined) {
            return '';
        }

        if (track === undefined) {
            return this.subtitleStyles[0] ?? '';
        }

        return this.subtitleStyles[track] ?? this.subtitleStyles[0] ?? '';
    }
}
