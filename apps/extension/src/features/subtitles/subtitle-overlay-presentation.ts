import { IndexedSubtitleModel } from '@/lib';
import { SubtitleAlignment, SubtitleSettings, allTextSubtitleSettings } from '@/lib/settings';
import { arrayEquals } from '@/lib/util';
import i18n from 'i18next';
import {
    CachingElementOverlay,
    ElementOverlay,
    ElementOverlayParams,
    KeyedHtml,
    OffsetAnchor,
} from '../../services/element-overlay';
import { SubtitleMarkup } from './subtitle-markup';
import { formatSubtitleOffset } from './subtitle-cues';

const BOUNDING_BOX_PADDING = 25;
const _intersects = (clientX: number, clientY: number, element: HTMLElement): boolean => {
    const rect = element.getBoundingClientRect();
    return (
        clientX >= rect.x - BOUNDING_BOX_PADDING &&
        clientX <= rect.x + rect.width + BOUNDING_BOX_PADDING &&
        clientY >= rect.y - BOUNDING_BOX_PADDING &&
        clientY <= rect.y + rect.height + BOUNDING_BOX_PADDING
    );
};

export class SubtitleOverlayPresentation {
    private notificationElementOverlayHideTimeout?: NodeJS.Timeout;
    private bottomSubtitlesElementOverlay: ElementOverlay;
    private topSubtitlesElementOverlay: ElementOverlay;
    private notificationElementOverlay: ElementOverlay;
    private shouldRenderBottomOverlay: boolean;
    private shouldRenderTopOverlay: boolean;
    private subtitleTrackAlignments: { [key: number]: SubtitleAlignment | undefined };
    private unblurredSubtitleTracks: { [key: number]: boolean | undefined };

    constructor(
        private readonly markup: SubtitleMarkup,
        private readonly video: () => HTMLMediaElement,
        private readonly onMouseOver: (event: MouseEvent) => void,
        private readonly onMouseOut: (event: MouseEvent) => void
    ) {
        this.shouldRenderBottomOverlay = true;
        this.shouldRenderTopOverlay = false;
        this.unblurredSubtitleTracks = {};
        this.subtitleTrackAlignments = { 0: 'bottom' };
        const { subtitlesElementOverlay, topSubtitlesElementOverlay, notificationElementOverlay } = this._overlays();
        this.bottomSubtitlesElementOverlay = subtitlesElementOverlay;
        this.topSubtitlesElementOverlay = topSubtitlesElementOverlay;
        this.notificationElementOverlay = notificationElementOverlay;
    }

    cacheHtml(subtitles: IndexedSubtitleModel[]) {
        const htmls = this.markup.buildSubtitlesHtml(subtitles);

        if (this.shouldRenderBottomOverlay && this.bottomSubtitlesElementOverlay instanceof CachingElementOverlay) {
            this.bottomSubtitlesElementOverlay.uncacheHtml();
            for (const html of htmls) {
                this.bottomSubtitlesElementOverlay.cacheHtml(html.key, html.html());
            }
        }
        if (this.shouldRenderTopOverlay && this.topSubtitlesElementOverlay instanceof CachingElementOverlay) {
            this.topSubtitlesElementOverlay.uncacheHtml();
            for (const html of htmls) {
                this.topSubtitlesElementOverlay.cacheHtml(html.key, html.html());
            }
        }
    }

    refreshCachedHtmlWindow(windowSubtitles: IndexedSubtitleModel[]) {
        const bottomWindowSubtitles: IndexedSubtitleModel[] = [];
        const topWindowSubtitles: IndexedSubtitleModel[] = [];
        for (const subtitle of windowSubtitles) {
            if (this._getSubtitleTrackAlignment(subtitle.track) === 'bottom') bottomWindowSubtitles.push(subtitle);
            else topWindowSubtitles.push(subtitle);
        }

        const updateOverlay = (subtitles: IndexedSubtitleModel[], overlay: ElementOverlay, shouldRender: boolean) => {
            if (!(overlay instanceof CachingElementOverlay)) return;
            const keep = new Set(subtitles.map((s) => String(s.index)));
            for (const key of overlay.cachedHtmlKeys()) {
                if (!keep.has(key)) overlay.removeCachedHtml(key);
            }
            if (!shouldRender) return;
            const uncachedSubtitles = subtitles.filter((s) => !overlay.hasCachedHtml(String(s.index)));
            const htmls = this.markup.buildSubtitlesHtml(uncachedSubtitles);
            for (const html of htmls) overlay.cacheHtml(html.key, html.html());
        };

        updateOverlay(bottomWindowSubtitles, this.bottomSubtitlesElementOverlay, this.shouldRenderBottomOverlay);
        updateOverlay(topWindowSubtitles, this.topSubtitlesElementOverlay, this.shouldRenderTopOverlay);
    }

    get bottomSubtitlePositionOffset(): number {
        return this.bottomSubtitlesElementOverlay.contentPositionOffset;
    }

    set bottomSubtitlePositionOffset(value: number) {
        this.bottomSubtitlesElementOverlay.contentPositionOffset = value;
    }

    get topSubtitlePositionOffset(): number {
        return this.topSubtitlesElementOverlay.contentPositionOffset;
    }

    set topSubtitlePositionOffset(value: number) {
        this.topSubtitlesElementOverlay.contentPositionOffset = value;
    }

    set subtitlesWidth(value: number) {
        this.bottomSubtitlesElementOverlay.contentWidthPercentage = value;
        this.topSubtitlesElementOverlay.contentWidthPercentage = value;
    }

    setSubtitleSettings(newSubtitleSettings: SubtitleSettings, refreshCache: () => void) {
        if (this.markup.settingsChanged(newSubtitleSettings)) refreshCache();

        const newAlignments = allTextSubtitleSettings(newSubtitleSettings).map((s) => s.subtitleAlignment);
        if (!arrayEquals(newAlignments, Object.values(this.subtitleTrackAlignments), (a, b) => a === b)) {
            this.subtitleTrackAlignments = newAlignments;
            this.shouldRenderBottomOverlay = Object.values(this.subtitleTrackAlignments).includes(
                'bottom' as SubtitleAlignment
            );
            this.shouldRenderTopOverlay = Object.values(this.subtitleTrackAlignments).includes(
                'top' as SubtitleAlignment
            );
            const { subtitleOverlayParams, topSubtitleOverlayParams, notificationOverlayParams } =
                this._elementOverlayParams();
            this._applyElementOverlayParams(this.bottomSubtitlesElementOverlay, subtitleOverlayParams);
            this._applyElementOverlayParams(this.topSubtitlesElementOverlay, topSubtitleOverlayParams);
            this._applyElementOverlayParams(this.notificationElementOverlay, notificationOverlayParams);
            this.bottomSubtitlesElementOverlay.hide();
            this.topSubtitlesElementOverlay.hide();
            this.notificationElementOverlay.hide();
        }

        this.unblurredSubtitleTracks = {};

        this.markup.setImageSettings(newSubtitleSettings);
    }

    private _getSubtitleTrackAlignment(trackIndex: number) {
        return this.subtitleTrackAlignments[trackIndex] || this.subtitleTrackAlignments[0];
    }

    private _applyElementOverlayParams(overlay: ElementOverlay, params: ElementOverlayParams) {
        overlay.offsetAnchor = params.offsetAnchor;
        overlay.fullscreenContainerClassName = params.fullscreenContainerClassName;
        overlay.fullscreenContentClassName = params.fullscreenContentClassName;
        overlay.nonFullscreenContainerClassName = params.nonFullscreenContainerClassName;
        overlay.nonFullscreenContentClassName = params.nonFullscreenContentClassName;
    }

    private _overlays() {
        const { subtitleOverlayParams, topSubtitleOverlayParams, notificationOverlayParams } =
            this._elementOverlayParams();

        return {
            subtitlesElementOverlay: new CachingElementOverlay(subtitleOverlayParams),
            topSubtitlesElementOverlay: new CachingElementOverlay(topSubtitleOverlayParams),
            notificationElementOverlay: new CachingElementOverlay(notificationOverlayParams),
        };
    }

    private _elementOverlayParams() {
        const subtitleOverlayParams: ElementOverlayParams = {
            targetElement: this.video(),
            nonFullscreenContainerClassName: 'asbplayer-subtitles-container-bottom',
            nonFullscreenContentClassName: 'asbplayer-subtitles',
            fullscreenContainerClassName: 'asbplayer-subtitles-container-bottom',
            fullscreenContentClassName: 'asbplayer-fullscreen-subtitles',
            offsetAnchor: OffsetAnchor.bottom,
            contentWidthPercentage: -1,
            onMouseOver: (event: MouseEvent) => this.onMouseOver?.(event),
            onMouseOut: (event: MouseEvent) => this.onMouseOut?.(event),
        };
        const topSubtitleOverlayParams: ElementOverlayParams = {
            targetElement: this.video(),
            nonFullscreenContainerClassName: 'asbplayer-subtitles-container-top',
            nonFullscreenContentClassName: 'asbplayer-subtitles',
            fullscreenContainerClassName: 'asbplayer-subtitles-container-top',
            fullscreenContentClassName: 'asbplayer-fullscreen-subtitles',
            offsetAnchor: OffsetAnchor.top,
            contentWidthPercentage: -1,
            onMouseOver: (event: MouseEvent) => this.onMouseOver?.(event),
            onMouseOut: (event: MouseEvent) => this.onMouseOut?.(event),
        };
        const notificationOverlayParams: ElementOverlayParams =
            this._getSubtitleTrackAlignment(0) === 'bottom'
                ? {
                      targetElement: this.video(),
                      nonFullscreenContainerClassName: 'asbplayer-notification-container-top',
                      nonFullscreenContentClassName: 'asbplayer-notification',
                      fullscreenContainerClassName: 'asbplayer-notification-container-top',
                      fullscreenContentClassName: 'asbplayer-notification',
                      offsetAnchor: OffsetAnchor.top,
                      contentWidthPercentage: -1,
                      onMouseOver: (event: MouseEvent) => this.onMouseOver?.(event),
                      onMouseOut: (event: MouseEvent) => this.onMouseOut?.(event),
                  }
                : {
                      targetElement: this.video(),
                      nonFullscreenContainerClassName: 'asbplayer-notification-container-bottom',
                      nonFullscreenContentClassName: 'asbplayer-notification',
                      fullscreenContainerClassName: 'asbplayer-notification-container-bottom',
                      fullscreenContentClassName: 'asbplayer-notification',
                      offsetAnchor: OffsetAnchor.bottom,
                      contentWidthPercentage: -1,
                      onMouseOver: (event: MouseEvent) => this.onMouseOver?.(event),
                      onMouseOut: (event: MouseEvent) => this.onMouseOut?.(event),
                  };

        return { subtitleOverlayParams, topSubtitleOverlayParams, notificationOverlayParams };
    }

    applyAnnotations(updatedWindowSubtitles: IndexedSubtitleModel[], onRendered: (index: number) => void) {
        if (updatedWindowSubtitles.length) {
            const htmls = this.markup.buildSubtitlesHtml(updatedWindowSubtitles);
            for (const [index, updatedWindowSubtitle] of updatedWindowSubtitles.entries()) {
                const html = htmls[index];
                if (this._getSubtitleTrackAlignment(updatedWindowSubtitle.track) === 'bottom') {
                    if (
                        this.shouldRenderBottomOverlay &&
                        this.bottomSubtitlesElementOverlay instanceof CachingElementOverlay
                    ) {
                        this.bottomSubtitlesElementOverlay.cacheHtml(html.key, html.html());
                    }
                } else {
                    if (
                        this.shouldRenderTopOverlay &&
                        this.topSubtitlesElementOverlay instanceof CachingElementOverlay
                    ) {
                        this.topSubtitlesElementOverlay.cacheHtml(html.key, html.html());
                    }
                }
                onRendered(updatedWindowSubtitle.index);
            }
        }
    }

    clearSubtitles() {
        this._setSubtitlesHtml(this.bottomSubtitlesElementOverlay, [{ html: () => '' }]);
        this._setSubtitlesHtml(this.topSubtitlesElementOverlay, [{ html: () => '' }]);
    }

    hideSubtitles() {
        this.bottomSubtitlesElementOverlay.hide();
        this.topSubtitlesElementOverlay.hide();
    }

    renderSubtitles(showingSubtitles: IndexedSubtitleModel[]) {
        this._resetUnblurState();
        if (this.shouldRenderBottomOverlay) {
            const showingSubtitlesBottom = showingSubtitles.filter(
                (s) => this._getSubtitleTrackAlignment(s.track) === 'bottom'
            );
            this._renderSubtitles(showingSubtitlesBottom, OffsetAnchor.bottom);
        }
        if (this.shouldRenderTopOverlay) {
            const showingSubtitlesTop = showingSubtitles.filter(
                (s) => this._getSubtitleTrackAlignment(s.track) === 'top'
            );
            this._renderSubtitles(showingSubtitlesTop, OffsetAnchor.top);
        }
    }

    showOffset(offset: number) {
        // glossable=false: the "+500 ms" offset flash is not subtitle text.
        this._appendSubtitlesHtml(
            this.markup.buildTextHtml(formatSubtitleOffset(offset), undefined, undefined, undefined, false)
        );
    }

    private _renderSubtitles(subtitles: IndexedSubtitleModel[], offset: OffsetAnchor) {
        if (offset == OffsetAnchor.top) {
            this._setSubtitlesHtml(this.topSubtitlesElementOverlay, this.markup.buildSubtitlesHtml(subtitles));
        } else {
            this._setSubtitlesHtml(this.bottomSubtitlesElementOverlay, this.markup.buildSubtitlesHtml(subtitles));
        }
    }

    private _resetUnblurState() {
        if (Object.keys(this.unblurredSubtitleTracks).length === 0) {
            return;
        }

        for (const element of [
            ...this.bottomSubtitlesElementOverlay.displayingElements(),
            ...this.topSubtitlesElementOverlay.displayingElements(),
        ]) {
            const track = Number(element.dataset.track);

            if (this.unblurredSubtitleTracks[track] === true) {
                element.classList.add('asbplayer-subtitles-blurred');
            }
        }

        this.unblurredSubtitleTracks = {};
    }

    invalidateHtml(keys: ReadonlySet<string>) {
        for (const overlay of [this.bottomSubtitlesElementOverlay, this.topSubtitlesElementOverlay]) {
            if (overlay instanceof CachingElementOverlay) {
                for (const key of keys) {
                    overlay.removeCachedHtml(key);
                }
            }
        }
    }

    dispose() {
        if (this.notificationElementOverlayHideTimeout) {
            clearTimeout(this.notificationElementOverlayHideTimeout);
            this.notificationElementOverlayHideTimeout = undefined;
        }

        this.bottomSubtitlesElementOverlay.dispose();
        this.topSubtitlesElementOverlay.dispose();
        this.notificationElementOverlay.dispose();
    }

    refresh() {
        if (this.shouldRenderBottomOverlay) this.bottomSubtitlesElementOverlay.refresh();
        if (this.shouldRenderTopOverlay) this.topSubtitlesElementOverlay.refresh();
        this.notificationElementOverlay.refresh();
    }

    unblur(track: number) {
        for (const element of [
            ...this.bottomSubtitlesElementOverlay.displayingElements(),
            ...this.topSubtitlesElementOverlay.displayingElements(),
        ]) {
            const elementTrack = Number(element.dataset.track);

            if (track === elementTrack && element.classList.contains('asbplayer-subtitles-blurred')) {
                this.unblurredSubtitleTracks[track] = true;
                element.classList.remove('asbplayer-subtitles-blurred');
            }
        }
    }

    notification(locKey: string, replacements?: { [key: string]: string }) {
        const text = i18n.t(locKey, replacements ?? {});
        // glossable=false: notifications (e.g. the loaded-subtitle file name) are
        // not subtitle text — never send them to the gloss translator.
        this.notificationElementOverlay.setHtml([
            { html: () => this.markup.buildTextHtml(text, undefined, undefined, undefined, false) },
        ]);

        if (this.notificationElementOverlayHideTimeout) {
            clearTimeout(this.notificationElementOverlayHideTimeout);
        }

        this.notificationElementOverlayHideTimeout = setTimeout(() => {
            this.notificationElementOverlay.hide();
            this.notificationElementOverlayHideTimeout = undefined;
        }, 3000);
    }

    showLoadedMessage(subtitleFileNames: string[], nonEmptyTrackIndex: number[], subtitles: IndexedSubtitleModel[]) {
        let loadedMessage: string;

        const nonEmptySubtitleFileNames: string[] = this._nonEmptySubtitleNames(subtitleFileNames, nonEmptyTrackIndex);

        if (nonEmptySubtitleFileNames.length === 0) {
            loadedMessage = subtitleFileNames[0];
        } else {
            loadedMessage = nonEmptySubtitleFileNames.join('<br>');
        }

        if (subtitles.length > 0) {
            const offset = subtitles[0].start - subtitles[0].originalStart;

            if (offset !== 0) {
                loadedMessage += `<br>${formatSubtitleOffset(offset)}`;
            }
        }

        const overlay =
            this._getSubtitleTrackAlignment(0) === 'bottom'
                ? this.bottomSubtitlesElementOverlay
                : this.topSubtitlesElementOverlay;
        this._setSubtitlesHtml(overlay, [
            {
                html: () => {
                    // glossable=false: this is the loaded-FILE-NAME flash rendered
                    // into the subtitle overlay — not subtitle text; never gloss it.
                    return this.markup.buildTextHtml(loadedMessage, undefined, undefined, undefined, false);
                },
            },
        ]);
    }

    private _nonEmptySubtitleNames(subtitleFileNames: string[], nonEmptyTrackIndex: number[]) {
        if (nonEmptyTrackIndex.length === 0) return [];

        const nonEmptySubtitleFileNames = [];
        for (let i = 0; i < nonEmptyTrackIndex.length; i++) {
            nonEmptySubtitleFileNames.push(subtitleFileNames[nonEmptyTrackIndex[i]]);
        }

        return nonEmptySubtitleFileNames;
    }

    private _setSubtitlesHtml(subtitlestOverlay: ElementOverlay, htmls: KeyedHtml[]) {
        subtitlestOverlay.setHtml(htmls);
    }

    private _appendSubtitlesHtml(html: string) {
        if (this.shouldRenderBottomOverlay) this.bottomSubtitlesElementOverlay.appendHtml(html);
        if (this.shouldRenderTopOverlay) this.topSubtitlesElementOverlay.appendHtml(html);
    }

    intersects(clientX: number, clientY: number): boolean {
        const bottomContainer = this.bottomSubtitlesElementOverlay.containerElement;

        if (bottomContainer !== undefined && _intersects(clientX, clientY, bottomContainer)) {
            return true;
        }

        const topContainer = this.topSubtitlesElementOverlay.containerElement;

        if (topContainer !== undefined && _intersects(clientX, clientY, topContainer)) {
            return true;
        }

        return false;
    }
}
