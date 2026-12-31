import { SubtitleMarkup } from './subtitle-markup';
import { SubtitleOverlayPresentation } from './subtitle-overlay-presentation';
import { DisplayCueSelector, subtitleWindow, currentSubtitleIndex, offsetSubtitleTimes } from './subtitle-cues';
import { VideoFetcher } from './subtitle-video-fetcher';
import {
    AutoPauseContext,
    CopyToClipboardMessage,
    OffsetFromVideoMessage,
    SubtitlesUpdatedFromVideoMessage,
    SubtitleModel,
    SubtitleHtml,
    VideoToExtensionCommand,
    IndexedSubtitleModel,
} from '@/lib';
import {
    AutoCopyableTracks,
    type AsbplayerSettings,
    DictionaryTrack,
    SeekableTracks,
    SettingsProvider,
    SubtitleSettings,
    calculateAutoCopyableTracksValue,
    calculateSeekableTracksValue,
    isTrackAutoCopyable,
    isTrackSeekable,
} from '@/lib/settings';
import { SubtitleCollection, SubtitleCollectionOptions, SubtitleSlice } from '@/lib/subtitle-collection';
import { DEFAULT_HOLD_MS } from '@/savi/subtitles/hold-subtitle';
import { SubtitleAnnotations } from '@/lib/subtitle-annotations';
import { arrayEquals, surroundingSubtitles } from '@/lib/util';
import { DictionaryProvider } from '@/lib/dictionary-db';
import Binding from '@/services/binding';
import { GlossProvider } from '@/savi/lookup/gloss';

export default class SubtitleController {
    private readonly context: Binding;

    private readonly settings: SettingsProvider;

    private showingSubtitles?: IndexedSubtitleModel[];
    private lastLoadedMessageTimestamp: number;
    private lastOffsetChangeTimestamp: number;
    private showingOffset?: number;
    private subtitlesInterval?: NodeJS.Timeout;
    private showingLoadedMessage: boolean;

    /** Display-only hold past a cue's end, in ms (see savi/hold-subtitle.ts).
     *  Pushed from settings by the binding; defaulted so the render loop is
     *  never reading undefined before the first settings refresh. */
    saviHoldSubtitleMs: number = DEFAULT_HOLD_MS;
    saviTranslationDisplay: AsbplayerSettings['saviTranslationDisplay'] = 'paused';
    translationTracks = new Set<number>();
    private showingTranslations?: boolean;
    private readonly cueSelector = new DisplayCueSelector();
    private readonly presentation: SubtitleOverlayPresentation;
    subtitleAnnotations: SubtitleAnnotations;
    /**
     * Seekable subittle collection is a subtitle collection that contains gap intervals for only "seekable" tracks.
     * Seekable tracks are eligible for play mode behavior, like condensed mode. This separate collection is needed
     * because the gap intervals are used to calculate the next subtitle for condensed mode, and this separate
     * collection excludes all subtitles that are not configured as "seekable.""
     */
    private seekableSubtitleCollection: SubtitleCollection<IndexedSubtitleModel>;

    disabledSubtitleTracks: { [key: number]: boolean | undefined };
    subtitleFileNames?: string[];
    _forceHideSubtitles: boolean;
    immersionHideSubtitles = false;
    _displaySubtitles: boolean;
    surroundingSubtitlesCountRadius: number;
    surroundingSubtitlesTimeRadius: number;
    autoCopyCurrentSubtitle: boolean;
    autoCopyableTracks: AutoCopyableTracks = calculateAutoCopyableTracksValue([0]);
    convertNetflixRuby: boolean;
    subtitleHtml: SubtitleHtml;
    refreshCurrentSubtitle: boolean;
    _preCacheDom;
    dictionaryTrackSettings?: DictionaryTrack[];
    autoPauseContext: AutoPauseContext = new AutoPauseContext();
    _seekableTracks: SeekableTracks = calculateSeekableTracksValue([0]);

    onNextSeekableToShow?: (subtitle: SubtitleModel) => void;
    onSeekableSlice?: (subtitle: SubtitleSlice<IndexedSubtitleModel>) => void;
    onOffsetChange?: () => void;
    onMouseOver?: (event: MouseEvent) => void;
    onMouseOut?: (event: MouseEvent) => void;
    // savi glossing (SV-12/13): supplies per-line gloss-ruby HTML for the primary
    // (target-language) track. Set by the binding; absent → no glossing.
    saviGloss?: GlossProvider;
    // savi on-demand hover glossing: fired when a line is about to stop showing,
    // so the hover feature can hold the line if the cursor is on it. Separate from
    // autoPauseContext (which the playback modes own).
    onSaviWillStopShowing?: (subtitle: SubtitleModel) => void;
    // savi encounter recording (SV-18): fired once as a line starts showing, so
    // watch-time exposure can be counted. Separate from autoPauseContext for the
    // same reason as above.
    onSaviStartedShowing?: (subtitle: SubtitleModel) => void;
    // Edge-trigger for onSaviStartedShowing (SV-28). subtitlesAt() reports
    // startedShowing on EVERY 100 ms poll tick inside showingCheckRadiusMs of a
    // line's start — and on every tick indefinitely while playback is paused
    // inside that window. The playback modes are shielded from that by
    // autoPauseContext's start-equality dedup; firing the savi hook from the
    // raw signal double-counted every line and runaway-counted paused ones.
    private _saviStartedShowingContext: AutoPauseContext = new AutoPauseContext();

    constructor(context: Binding, dictionary: DictionaryProvider, settings: SettingsProvider) {
        this.context = context;

        this.settings = settings;
        this._preCacheDom = false;
        this.showingSubtitles = [];

        this.disabledSubtitleTracks = {};

        this._forceHideSubtitles = false;
        this._displaySubtitles = true;
        this.lastLoadedMessageTimestamp = 0;
        this.lastOffsetChangeTimestamp = 0;
        this.showingOffset = undefined;
        this.surroundingSubtitlesCountRadius = 1;
        this.surroundingSubtitlesTimeRadius = 5000;
        this.showingLoadedMessage = false;
        this.autoCopyCurrentSubtitle = false;
        this.convertNetflixRuby = false;
        this.subtitleHtml = SubtitleHtml.remove;
        this.refreshCurrentSubtitle = false;
        this._saviStartedShowingContext.onStartedShowing = (subtitle) => this.onSaviStartedShowing?.(subtitle);
        const video = () => this.context.video;
        const markup = new SubtitleMarkup(
            video,
            () => this.dictionaryTrackSettings,
            () => this.saviGloss
        );
        this.presentation = new SubtitleOverlayPresentation(
            markup,
            video,
            (event) => this.onMouseOver?.(event),
            (event) => this.onMouseOut?.(event)
        );
        const subtitleCollectionOptions: SubtitleCollectionOptions = {
            showingCheckRadiusMs: 150,
            returnLastShown: true,
            returnNextToShow: true,
        };
        this.subtitleAnnotations = new SubtitleAnnotations(
            dictionary,
            this.settings,
            subtitleCollectionOptions,
            this.context.registeredVideoSrc,
            (updatedSubtitles) => this._subtitleAnnotationsUpdated(updatedSubtitles),
            () => this.context.video.currentTime * 1000,
            new VideoFetcher(() => this.context.registeredVideoSrc)
        );
        this.seekableSubtitleCollection = new SubtitleCollection(subtitleCollectionOptions);
    }

    get subtitles() {
        return this.subtitleAnnotations.subtitles;
    }

    set subtitles(subtitles) {
        this.subtitleAnnotations.setSubtitles(subtitles);
        this.seekableSubtitleCollection.setSubtitles(
            subtitles.filter((s) => isTrackSeekable(this._seekableTracks, s.track))
        );
        this.autoPauseContext.clear();
        this._saviStartedShowingContext.clear();
    }

    set seekableTracks(seekableTracks: SeekableTracks) {
        this._seekableTracks = seekableTracks;
        this.seekableSubtitleCollection.setSubtitles(
            this.subtitleAnnotations.subtitles.filter((s) => isTrackSeekable(this._seekableTracks, s.track))
        );
    }

    reset() {
        this.translationTracks.clear();
        this.subtitles = [];
        this.subtitleFileNames = undefined;
        this.cacheHtml();
        this.subtitleAnnotations.reset();
        this.seekableSubtitleCollection.setSubtitles([]);
    }

    cacheHtml() {
        this.presentation.cacheHtml(this._windowSubtitles());
    }

    private _windowSubtitles(): IndexedSubtitleModel[] {
        return subtitleWindow(this.subtitleAnnotations, this.context.video.currentTime * 1000);
    }

    get bottomSubtitlePositionOffset(): number {
        return this.presentation.bottomSubtitlePositionOffset;
    }
    set bottomSubtitlePositionOffset(value: number) {
        this.presentation.bottomSubtitlePositionOffset = value;
    }
    get topSubtitlePositionOffset(): number {
        return this.presentation.topSubtitlePositionOffset;
    }
    set topSubtitlePositionOffset(value: number) {
        this.presentation.topSubtitlePositionOffset = value;
    }
    set subtitlesWidth(value: number) {
        this.presentation.subtitlesWidth = value;
    }
    setSubtitleSettings(settings: SubtitleSettings) {
        this.presentation.setSubtitleSettings(settings, () => this.cacheHtml());
    }

    set displaySubtitles(displaySubtitles: boolean) {
        this._displaySubtitles = displaySubtitles;
        this.showingSubtitles = undefined;
    }

    set forceHideSubtitles(forceHideSubtitles: boolean) {
        this._forceHideSubtitles = forceHideSubtitles;
        this.showingSubtitles = undefined;
    }

    private _subtitleAnnotationsUpdated(updatedSubtitles: IndexedSubtitleModel[]): void {
        const updatedIndexes = new Set(updatedSubtitles.map((s) => s.index));
        const updatedWindowSubtitles = this._windowSubtitles().filter((s) => updatedIndexes.has(s.index));
        this.presentation.applyAnnotations(updatedWindowSubtitles, (index) => {
            if (this.showingSubtitles?.some((s) => s.index === index)) this.refreshCurrentSubtitle = true;
        });
        const command: VideoToExtensionCommand<SubtitlesUpdatedFromVideoMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'subtitlesUpdated',
                updatedSubtitles,
            },
            src: this.context.registeredVideoSrc,
        };
        browser.runtime.sendMessage(command);
    }

    bind() {
        this.subtitleAnnotations.bind();

        this.subtitlesInterval = setInterval(() => {
            if (this.lastLoadedMessageTimestamp > 0 && Date.now() - this.lastLoadedMessageTimestamp < 1000) {
                return;
            }

            if (this.showingLoadedMessage) {
                this.presentation.clearSubtitles();
                this.showingLoadedMessage = false;
            }

            if (this.subtitles.length === 0) {
                return;
            }

            const showOffset = this.lastOffsetChangeTimestamp > 0 && Date.now() - this.lastOffsetChangeTimestamp < 1000;
            const offset = showOffset ? this._computeOffset() : 0;
            const slice = this.subtitleAnnotations.subtitlesAt(this.context.video.currentTime * 1000);
            const seekableSlice = this.seekableSubtitleCollection.subtitlesAt(this.context.video.currentTime * 1000);

            const showingSubtitles = this.cueSelector.findShowing(
                slice,
                this.context.video.currentTime * 1000,
                () => this.subtitles,
                this.saviHoldSubtitleMs,
                (s) => this._trackEnabled(s)
            );

            this.onSeekableSlice?.(seekableSlice);

            if (slice.willStopShowing && this._trackEnabled(slice.willStopShowing)) {
                this.autoPauseContext.willStopShowing(slice.willStopShowing);
                this.onSaviWillStopShowing?.(slice.willStopShowing);
            }

            if (slice.startedShowing && this._trackEnabled(slice.startedShowing)) {
                this.autoPauseContext.startedShowing(slice.startedShowing);
                this._saviStartedShowingContext.startedShowing(slice.startedShowing);
            }

            if (seekableSlice.nextToShow && seekableSlice.nextToShow.length > 0) {
                this.onNextSeekableToShow?.(seekableSlice.nextToShow[0]);
            }

            const subtitlesAreNew =
                this.showingSubtitles === undefined ||
                !arrayEquals(showingSubtitles, this.showingSubtitles, (a, b) => a.index === b.index);

            if (subtitlesAreNew) {
                this.showingSubtitles = showingSubtitles;
                this._autoCopyToClipboard(showingSubtitles);
                this.presentation.refreshCachedHtmlWindow(this._windowSubtitles());
            }

            const shouldRenderOffset =
                (showOffset && offset !== this.showingOffset) || (!showOffset && this.showingOffset !== undefined);

            // Pause can change within a cue. Keep capture, timing and clipboard
            // work tied to the original cues, and redraw only the overlay.
            const showTranslations =
                this.translationTracks.size === 0 ||
                this.saviTranslationDisplay === 'always' ||
                (this.saviTranslationDisplay === 'paused' && this.context.video.paused);
            if ((!showOffset && !this._displaySubtitles) || this._forceHideSubtitles || this.immersionHideSubtitles) {
                this.presentation.hideSubtitles();
            } else if (
                subtitlesAreNew ||
                shouldRenderOffset ||
                this.refreshCurrentSubtitle ||
                this.showingTranslations !== showTranslations
            ) {
                if (this.refreshCurrentSubtitle) this.refreshCurrentSubtitle = false;
                this.showingTranslations = showTranslations;
                this.presentation.renderSubtitles(
                    showTranslations
                        ? showingSubtitles
                        : showingSubtitles.filter((s) => !this.translationTracks.has(s.track))
                );

                if (showOffset) {
                    this.presentation.showOffset(offset);
                    this.showingOffset = offset;
                } else {
                    this.showingOffset = undefined;
                }
            }
        }, 100);
    }

    private _autoCopyToClipboard(subtitles: SubtitleModel[]) {
        if (this.autoCopyCurrentSubtitle && subtitles.length > 0 && document.hasFocus()) {
            const text = subtitles
                .filter((s) => isTrackAutoCopyable(this.autoCopyableTracks, s.track))
                .map((s) => s.text)
                .filter((text) => text !== '')
                .join('\n');

            if (text !== '') {
                const command: VideoToExtensionCommand<CopyToClipboardMessage> = {
                    sender: 'asbplayer-video',
                    message: {
                        command: 'copy-to-clipboard',
                        dataUrl: `data:,${encodeURIComponent(text)}`,
                    },
                    src: this.context.registeredVideoSrc,
                };

                browser.runtime.sendMessage(command);
            }
        }
    }

    private _trackEnabled(subtitle: SubtitleModel) {
        return subtitle.track === undefined || !this.disabledSubtitleTracks[subtitle.track];
    }

    /** savi glossing: a line's gloss labels resolved asynchronously — drop the
     *  cached HTML for that line (by text) plus the showing lines, and force a
     *  re-render so the labels appear. The by-text invalidation is essential for
     *  PREFETCHED lines: a cue's HTML is cached when it enters the render window as
     *  `nextToShow`, before it's on screen, so a gloss that settles during that
     *  window would otherwise leave the stale plain HTML to render when it shows. */
    notifyGlossReady(text?: string) {
        const keys = new Set<string>();
        for (const subtitle of this.showingSubtitles ?? []) {
            keys.add(String(subtitle.index));
        }
        if (text !== undefined) {
            for (const subtitle of this._windowSubtitles()) {
                if (subtitle.text === text) {
                    keys.add(String(subtitle.index));
                }
            }
        }
        this.presentation.invalidateHtml(keys);
        this.refreshCurrentSubtitle = true;
    }

    unbind() {
        this.subtitleAnnotations.unbind();

        if (this.subtitlesInterval) {
            clearInterval(this.subtitlesInterval);
            this.subtitlesInterval = undefined;
        }

        this.presentation.dispose();
        this.onNextSeekableToShow = undefined;
        this.onSeekableSlice = undefined;
        this.onOffsetChange = undefined;
        this.onMouseOver = undefined;
        this.onMouseOut = undefined;
    }

    refresh() {
        this.presentation.refresh();
    }

    subtitleAtIndex(index: number): [IndexedSubtitleModel | null, SubtitleModel[] | null] {
        const subtitle = this.subtitles[index];
        if (!subtitle) return [null, null];
        return [
            subtitle,
            surroundingSubtitles(
                this.subtitles,
                index,
                this.surroundingSubtitlesCountRadius,
                this.surroundingSubtitlesTimeRadius
            ),
        ];
    }

    currentSubtitle(): [IndexedSubtitleModel | null, SubtitleModel[] | null] {
        const index = currentSubtitleIndex(
            this.subtitles,
            1000 * this.context.video.currentTime,
            this.disabledSubtitleTracks
        );
        return index === null ? [null, null] : this.subtitleAtIndex(index);
    }

    unblur(track: number) {
        this.presentation.unblur(track);
    }

    offset(offset: number, skipNotifyPlayer = false) {
        if (!this.subtitles || this.subtitles.length === 0) {
            return;
        }

        this.subtitles = offsetSubtitleTimes(this.subtitles, offset);

        this.lastOffsetChangeTimestamp = Date.now();

        if (!skipNotifyPlayer) {
            const command: VideoToExtensionCommand<OffsetFromVideoMessage> = {
                sender: 'asbplayer-video',
                message: {
                    command: 'offset',
                    value: offset,
                },
                src: this.context.registeredVideoSrc,
            };

            browser.runtime.sendMessage(command);
        }

        this.onOffsetChange?.();

        this.settings.getSingle('rememberSubtitleOffset').then((rememberSubtitleOffset) => {
            if (rememberSubtitleOffset) {
                this.settings.set({ lastSubtitleOffset: offset });
            }
        });
    }

    private _computeOffset(): number {
        if (!this.subtitles || this.subtitles.length === 0) {
            return 0;
        }

        const s = this.subtitles[0];
        return s.start - s.originalStart;
    }

    notification(locKey: string, replacements?: { [key: string]: string }) {
        this.presentation.notification(locKey, replacements);
    }

    showLoadedMessage(nonEmptyTrackIndex: number[]) {
        if (!this.subtitleFileNames) return;
        this.presentation.showLoadedMessage(this.subtitleFileNames, nonEmptyTrackIndex, this.subtitles);
        this.showingLoadedMessage = true;
        this.lastLoadedMessageTimestamp = Date.now();
    }

    intersects(clientX: number, clientY: number): boolean {
        return this.presentation.intersects(clientX, clientY);
    }
}
