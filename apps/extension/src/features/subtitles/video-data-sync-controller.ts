import { noteProblem } from '@/savi/player-problems';
import { SaviSubtitleAutoLoad, type OpenSubtitlesLoadOptions } from './savi-subtitle-auto-load';
import { pickerClient, VideoDataPickerPlayback } from './video-data-picker';
import { syncSubtitleTracks, subtitlesForUrl } from './subtitle-track-download';
import { buildVideoDataModel, matchAvailableTracks, defaultVideoName } from './video-data-model';
import {
    ConfirmedVideoDataSubtitleTrack,
    SerializedSubtitleFile,
    VideoData,
    VideoDataSubtitleTrack,
    VideoDataUiModel,
    VideoDataUiOpenReason,
} from '@/lib';
import { AsbplayerSettings, SettingsProvider } from '@/lib/settings';
import { base64ToBlob } from '@/lib/base64';
import Binding from '@/services/binding';
import { currentPageDelegate } from '@/services/pages';
import UiFrame, { uiFrameForPage } from '@/services/ui-frame';
import i18n from 'i18next';
import { ExtensionGlobalStateProvider } from '@/services/extension-global-state-provider';
import { isOnTutorialPage } from '@/services/tutorial';
import { subtitleSourceMatchesUrl } from '@/savi/subtitles/subtitle-source';
import {
    displayNameFor,
    localVideoName,
    videoFilenameFromUrl,
    type ParsedVideoName,
} from '@/savi/watch-review/local-video';

declare global {
    function cloneInto(obj: any, targetScope: any, options?: any): any;
}

interface ShowOptions {
    reason: VideoDataUiOpenReason;
    fromAsbplayerId?: string;
}

// Shared by controller instances so simultaneous video bindings cannot consume
// one another's replies. These are correlation tokens, not credentials.
let syncRequestSequence = 0;
const nextSyncRequestId = () => String(++syncRequestSequence);

const globalStateProvider = new ExtensionGlobalStateProvider();

export { videoDataMatchesEpisode } from './subtitle-track-download';

export default class VideoDataSyncController {
    private readonly _context: Binding;
    private readonly _domain: string;
    private readonly _frame: UiFrame;
    private readonly _settings: SettingsProvider;

    private _autoSync?: boolean;
    private _lastLanguagesSynced: { [key: string]: string[] };
    private _emptySubtitle: VideoDataSubtitleTrack;
    private _syncedData?: VideoData;
    private _syncedDataRequestId?: string;
    private _selectionVersion = 0;
    /** Filename-derived identity for a delegate-less page (SV-44). Set only on
     *  that path; a streaming page leaves it undefined and keeps using the
     *  site's own basename. */
    private _localVideo?: ParsedVideoName;
    /** Whether the delegate-less page's URL actually named a video FILE, as
     *  opposed to a title scraped off an ordinary page. Gates the failure
     *  prompt — see `_syncGenericVideoPage`. */
    private _localVideoIsAFile = false;
    private readonly _pickerPlayback: VideoDataPickerPlayback;
    private readonly _saviAutoLoad: SaviSubtitleAutoLoad;
    private _autoSyncAttempted: boolean = false;
    private _saviAutoLoadAttempted: boolean = false;
    private _dataReceivedListener?: (event: Event) => void;
    private _episodeSyncRetry?: number;
    private _episodeSyncRetryAttempts = 0;
    private _episodeSyncRetryLocation?: string;
    private _isTutorial: boolean;

    constructor(context: Binding, settings: SettingsProvider) {
        this._context = context;
        this._settings = settings;
        this._autoSync = false;
        this._lastLanguagesSynced = {};
        this._emptySubtitle = {
            id: '-',
            language: '-',
            url: '-',
            label: i18n.t('extension.videoDataSync.emptySubtitleTrack'),
            extension: 'srt',
        };
        this._domain = new URL(window.location.href).host;
        this._frame = uiFrameForPage('videoDataSync');
        this._isTutorial = isOnTutorialPage();
        this._pickerPlayback = new VideoDataPickerPlayback(context, () => this._frame?.hide());
        this._saviAutoLoad = new SaviSubtitleAutoLoad({
            context,
            settings,
            syncedData: () => this._syncedData,
            lastLanguage: (slot) => this.lastLanguagesSynced[slot],
            localVideo: () => this._localVideo,
            syncData: (tracks, language) => this._syncData(tracks, language),
            loadOpenSubtitles: (options) => this.fetchAndLoadOpenSubtitles(options),
            rememberLanguages: (languages) => this._rememberLanguages(languages),
            downloadGuard: () => this._subtitleDownloadGuard(),
        });
    }

    private get lastLanguagesSynced(): string[] {
        return this._lastLanguagesSynced[this._domain] ?? [];
    }

    private set lastLanguagesSynced(value: string[]) {
        this._lastLanguagesSynced[this._domain] = value;
    }

    unbind() {
        if (this._dataReceivedListener) {
            document.removeEventListener('asbplayer-synced-data', this._dataReceivedListener, false);
        }

        this._dataReceivedListener = undefined;
        this._syncedDataRequestId = undefined;
        this._selectionVersion++;
        this._resetEpisodeSyncRetry();
        this._syncedData = undefined;
        this._pickerPlayback.reset();
    }

    updateSettings({ streamingAutoSync, streamingLastLanguagesSynced }: AsbplayerSettings) {
        this._autoSync = streamingAutoSync;
        this._lastLanguagesSynced = streamingLastLanguagesSynced;

        if (this._frame.clientIfLoaded !== undefined) {
            this._context.settings.getSingle('themeType').then((themeType) => {
                const profilesPromise = this._context.settings.profiles();
                const activeProfilePromise = this._context.settings.activeProfile();
                Promise.all([profilesPromise, activeProfilePromise]).then(([profiles, activeProfile]) => {
                    this._frame.clientIfLoaded?.updateState({
                        settings: {
                            themeType,
                            profiles,
                            activeProfile: activeProfile?.name,
                        },
                    });
                });
            });
        }
    }

    get pickerVisible(): boolean {
        return !this._frame.hidden;
    }

    get openedLocation(): string | undefined {
        return this._pickerPlayback.openedLocation;
    }

    async requestSubtitles() {
        // While the picker is open on the same location, skip refresh so
        // player events do not clobber an in-progress user selection. On a
        // true soft-navigation, dismiss the stale picker and continue.
        if (this.pickerVisible) {
            if (this.openedLocation !== undefined && window.location.href !== this.openedLocation) {
                this._hideAndResume();
            } else {
                return;
            }
        }

        const pageDelegate = await currentPageDelegate();

        // SV-44: a video played from disk (or on any site we have no delegate
        // for) has no page script to ask for tracks — which is exactly why
        // both gates below used to return here, taking the savi auto-load and
        // the picker with them. There is still a video and still a filename,
        // so it gets its own path rather than nothing.
        if (!this._context.hasPageScript || !pageDelegate?.isVideoPage()) {
            await this._syncGenericVideoPage();
            return;
        }

        this._localVideo = undefined;
        this._localVideoIsAFile = false;
        this._syncedData = undefined;
        this._autoSyncAttempted = false;
        this._saviAutoLoadAttempted = false;

        if (!this._dataReceivedListener) {
            this._dataReceivedListener = (event: Event) => {
                const data = (event as CustomEvent).detail as VideoData;
                this._setSyncedData(data);
            };
            document.addEventListener('asbplayer-synced-data', this._dataReceivedListener, false);
        }

        await this._dispatchSyncedDataRequest();
    }

    private async _dispatchSyncedDataRequest() {
        const pageDelegate = await currentPageDelegate();

        if (!this._context.hasPageScript || !pageDelegate?.isVideoPage()) {
            return;
        }

        if (pageDelegate.config.key === 'youtube') {
            const targetTranslationLanguageCodes =
                (await this._settings.getSingle('streamingPages')).youtube.targetLanguages ?? [];
            this._syncedDataRequestId = nextSyncRequestId();
            let payload = { targetTranslationLanguageCodes, requestId: this._syncedDataRequestId };
            if (typeof cloneInto === 'function') {
                payload = cloneInto(payload, document.defaultView);
            }
            document.dispatchEvent(new CustomEvent('asbplayer-get-synced-data', { detail: payload }));
        } else if (pageDelegate.config.key === 'netflix') {
            this._syncedDataRequestId = nextSyncRequestId();
            let payload = { requestId: this._syncedDataRequestId };
            if (typeof cloneInto === 'function') {
                payload = cloneInto(payload, document.defaultView);
            }
            document.dispatchEvent(new CustomEvent('asbplayer-get-synced-data', { detail: payload }));
        } else {
            document.dispatchEvent(new CustomEvent('asbplayer-get-synced-data'));
        }
    }

    private _scheduleEpisodeSyncRetry() {
        const location = window.location.href;

        if (this._episodeSyncRetryLocation !== location) {
            this._resetEpisodeSyncRetry();
            this._episodeSyncRetryLocation = location;
        }

        if (this._episodeSyncRetry !== undefined || this._episodeSyncRetryAttempts >= 3) {
            return;
        }

        this._episodeSyncRetryAttempts++;
        this._episodeSyncRetry = window.setTimeout(() => {
            this._episodeSyncRetry = undefined;
            void this._dispatchSyncedDataRequest();
        }, 500);
    }

    private _resetEpisodeSyncRetry() {
        if (this._episodeSyncRetry !== undefined) {
            window.clearTimeout(this._episodeSyncRetry);
        }

        this._episodeSyncRetry = undefined;
        this._episodeSyncRetryAttempts = 0;
        this._episodeSyncRetryLocation = undefined;
    }

    /**
     * Subtitle sync for a page with no delegate: a `file://` video, or any site
     * asbplayer does not know (SV-44).
     *
     * There is no page script to ask for tracks, so instead of dispatching
     * `asbplayer-get-synced-data` and awaiting a reply, we synthesize the same
     * `VideoData` locally from the filename and feed it through the identical
     * `_setSyncedData` path. Everything downstream — the savi auto-load, the
     * OpenSubtitles fallback, the picker — then works unchanged.
     *
     * `subtitles: []` (not `undefined`) is load-bearing: `undefined` means
     * "still loading" to `_setSyncedData` and the picker, and would leave both
     * waiting for a reply that is never coming. An empty array is the truth —
     * we looked, and a bare video element offers no tracks.
     */
    private async _syncGenericVideoPage() {
        this._syncedData = undefined;
        this._localVideo = undefined;
        this._localVideoIsAFile = false;
        this._autoSyncAttempted = false;
        this._saviAutoLoadAttempted = false;

        // Only bother when the page is actually playing something. Without
        // this, every ordinary web page with a stray <video> would mint an
        // episode out of its document title.
        if (!this._hasPlayableVideo()) {
            return;
        }

        const parsed = localVideoName(window.location.href, document.title);

        if (parsed.title.trim().length === 0) {
            console.info('[savi local video] no usable name from the URL or page title — not searching');
            return;
        }

        // Provenance decides whether a failed search is worth interrupting for.
        // A URL that names a video FILE means the user deliberately opened one
        // thing to watch; a name scraped from document.title could be any page
        // that happens to contain a <video>, and prompting on those would fire
        // on every news-site clip and autoplaying banner. See `_promptable`.
        this._localVideoIsAFile = videoFilenameFromUrl(window.location.href) !== undefined;
        this._localVideo = parsed;
        await this._setSyncedData({ basename: displayNameFor(parsed), subtitles: [] });
    }

    /** Whether this binding's video is a real, playing-capable media element —
     *  it has a source and a duration the browser could read. */
    private _hasPlayableVideo(): boolean {
        const video = this._context.video;
        if (!video) {
            return false;
        }
        const hasSource = Boolean(video.currentSrc || video.src);
        return hasSource && (Number.isFinite(video.duration) ? video.duration > 0 : true);
    }

    async show({ reason, fromAsbplayerId }: ShowOptions) {
        const client = await this._client();
        const additionalFields: Partial<VideoDataUiModel> = {
            open: true,
            openReason: reason,
        };

        if (fromAsbplayerId !== undefined) {
            additionalFields.openedFromAsbplayerId = fromAsbplayerId;
        }

        const model = await this._buildModel(additionalFields);
        this._prepareShow();
        client.updateState(model);
    }

    private _buildModel(additionalFields: Partial<VideoDataUiModel>) {
        return buildVideoDataModel(
            {
                syncedData: () => this._syncedData,
                matchTracks: () => this._matchLastSyncedWithAvailableTracks(),
                hideTrackPreference: () => this._pageHidesTrackPrefToggle(),
                tutorial: this._isTutorial,
                context: this._context,
                globalStateProvider,
            },
            additionalFields
        );
    }
    private _matchLastSyncedWithAvailableTracks() {
        return matchAvailableTracks(this._syncedData?.subtitles ?? [], this._emptySubtitle, this.lastLanguagesSynced);
    }

    private async _setSyncedData(data: VideoData) {
        // A late reply must not replace a newer request, even on the same URL.
        if (data.requestId !== undefined && data.requestId !== this._syncedDataRequestId) {
            return;
        }
        if (data.stale || !subtitleSourceMatchesUrl(data.sourceUrl, window.location.href)) {
            console.info('[savi subtitle sync] discarding response after Netflix page/player changed');
            this._scheduleEpisodeSyncRetry();
            return;
        }

        this._resetEpisodeSyncRetry();

        const wasLoading = this._syncedData?.subtitles === undefined;
        this._syncedData = data;

        // Savi (SV-8): before the upstream remembered-language auto-sync, try to
        // auto-load the streaming player's own track in the learner's target
        // language (or an OpenSubtitles fallback). Runs once per request cycle and
        // only with the picker closed; on success we're done. On failure we fall
        // through to the unchanged upstream behavior below.
        if (this._syncedData?.subtitles !== undefined && !this.pickerVisible && !this._saviAutoLoadAttempted) {
            this._saviAutoLoadAttempted = true;

            if (await this._trySaviAutoLoad()) {
                return;
            }

            // SV-44: on a local video file, a failed auto-load used to be a
            // console line and nothing else — leaving a video playing with no
            // subtitles and no hint that anything could be done about it. A
            // streaming page still has its own tracks to fall back on; a file
            // on disk has nothing, so open the picker with the parsed name
            // filled in and let the user search for it by hand.
            if (this._localVideoIsAFile && !this.pickerVisible) {
                console.info('[savi local video] no subtitles found automatically — opening the picker to search');
                await this.show({ reason: VideoDataUiOpenReason.failedToAutoLoadPreferredTrack });
                return;
            }
        }

        if (this._syncedData?.subtitles !== undefined && (await this._canAutoSync())) {
            if (!this._autoSyncAttempted) {
                this._autoSyncAttempted = true;
                const subs = this._matchLastSyncedWithAvailableTracks();

                if (subs.completeMatch && !this.pickerVisible) {
                    const autoSelectedTracks: VideoDataSubtitleTrack[] = subs.autoSelectedTracks;
                    await this._syncData(autoSelectedTracks);
                } else if (!subs.completeMatch && !this.pickerVisible) {
                    const shouldPrompt = await this._settings.getSingle('streamingAutoSyncPromptOnFailure');

                    if (shouldPrompt) {
                        await this.show({ reason: VideoDataUiOpenReason.failedToAutoLoadPreferredTrack });
                    }
                } else if (wasLoading) {
                    // Picker is open in loading state. Populate it now that tracks have arrived.
                    this._frame.clientIfLoaded?.updateState(await this._buildModel({}));
                }
            }
        } else if (!this.pickerVisible || wasLoading) {
            this._frame.clientIfLoaded?.updateState(await this._buildModel({}));
        }
    }

    // SV-8: auto-load the target-language subtitle without the picker. Returns
    // true when a track was loaded. Path A = the streaming player's own track in
    // the target language; Path B = an OpenSubtitles search (fallback, only when
    // a key is configured). Any failure is swallowed so we fall back cleanly.
    // The roaming target language / OpenSubtitles key, fetched FRESH from the
    // cloud (via the background) on each video so a language set on another device
    // — e.g. the desktop app — applies here without reopening the extension. The
    // local cache is the fallback when the cloud is unreachable / signed out.
    private _trySaviAutoLoad() {
        return this._saviAutoLoad.tryCurrent();
    }

    private _rememberLanguages(languages: string[]) {
        this.lastLanguagesSynced = languages;
        return this._context.settings.set({ streamingLastLanguagesSynced: this._lastLanguagesSynced });
    }

    fetchAndLoadOpenSubtitles(options: OpenSubtitlesLoadOptions): Promise<boolean> {
        return this._saviAutoLoad.fetchAndLoadOpenSubtitles(options);
    }

    private async _canAutoSync(): Promise<boolean> {
        const page = await currentPageDelegate();

        if (page === undefined) {
            return this._autoSync ?? false;
        }

        return this._autoSync === true && page.canAutoSync(this._context.video);
    }

    private async _pageHidesTrackPrefToggle() {
        return (await currentPageDelegate())?.config?.hideRememberTrackPreferenceToggle ?? false;
    }

    private _client() {
        return pickerClient({
            frame: () => this._frame,
            context: this._context,
            settings: this._settings,
            globalStateProvider,
            hideAndResume: () => this._hideAndResume(),
            downloadGuard: () => this._subtitleDownloadGuard(),
            syncData: (tracks, syncWith) => this._syncDataArray(tracks, syncWith),
            syncSubtitles: (files, flatten) => this._syncSubtitles(files, flatten),
            rememberLanguages: (languages) => this._rememberLanguages(languages),
            reportError: async (error) => {
                await this._reportError(error);
            },
        });
    }

    private _prepareShow() {
        this._pickerPlayback.prepareShow();
    }

    private _hideAndResume() {
        this._pickerPlayback.hideAndResume();
    }

    private _syncData(data: VideoDataSubtitleTrack[], language?: string) {
        const basename = this._syncedData?.basename;
        return this._syncTracks(
            data.map((track) => ({ ...track, name: defaultVideoName(basename, track) })),
            undefined,
            language
        );
    }

    private _syncDataArray(data: ConfirmedVideoDataSubtitleTrack[], syncWithAsbplayerId?: string) {
        return this._syncTracks(data, syncWithAsbplayerId);
    }

    private _subtitleDownloadGuard() {
        const sourceUrl = this._syncedData?.sourceUrl ?? window.location.href;
        const requestId = this._syncedData?.requestId;
        return () =>
            subtitleSourceMatchesUrl(sourceUrl, window.location.href) &&
            (requestId === undefined || requestId === this._syncedDataRequestId);
    }

    private async _syncTracks(
        data: ConfirmedVideoDataSubtitleTrack[],
        syncWithAsbplayerId?: string,
        language?: string
    ) {
        const currentChoices = () =>
            data.every((track, index) => {
                if (track.translationOf && (index === 0 || track.translationOf !== data[0]?.id)) return false;
                if (!track.captionSource && !track.translationOf) return true;
                return this._syncedData?.subtitles?.some(
                    (t) =>
                        t.id === track.id &&
                        t.captionSource === track.captionSource &&
                        t.translationOf === track.translationOf
                );
            });
        if (!currentChoices()) return false;
        const pageIsCurrent = this._subtitleDownloadGuard();
        const selection = ++this._selectionVersion;
        const isCurrent = () => pageIsCurrent() && selection === this._selectionVersion && currentChoices();
        return syncSubtitleTracks(
            {
                syncedData: () => this._syncedData,
                downloadGuard: () => isCurrent,
                subtitlesForUrl: (...args) => this._subtitlesForUrl(...args),
                syncSubtitles: (...args) => this._syncSubtitles(...args),
                setTranslationTracks: (tracks) => {
                    this._context.subtitleController.translationTracks = tracks;
                    this._context.subtitleController.refreshCurrentSubtitle = true;
                },
                reportError: async (error) => {
                    await this._reportError(error);
                },
            },
            data,
            syncWithAsbplayerId,
            language
        );
    }

    private _syncSubtitles(
        serializedFiles: SerializedSubtitleFile[],
        flatten: boolean,
        syncWithAsbplayerId?: string,
        language?: string,
        isCurrent?: () => boolean
    ) {
        const files = serializedFiles.map((f) => new File([base64ToBlob(f.base64, 'text/plain')], f.name));
        return this._context.loadSubtitles(files, flatten, syncWithAsbplayerId, language, isCurrent);
    }

    private async _subtitlesForUrl(
        name: string,
        language: string | undefined,
        extension: string,
        url: string | string[],
        localFile: boolean | undefined,
        sourceEpisodeId?: string,
        sourceUrl?: string
    ): Promise<SerializedSubtitleFile[] | undefined> {
        return subtitlesForUrl(
            { nextSyncRequestId, notify: (message) => this._context.subtitleController.notification(message) },
            name,
            language,
            extension,
            url,
            localFile,
            sourceEpisodeId,
            sourceUrl
        );
    }

    private async _reportError(_error: string) {
        noteProblem('subtitles');
        const error = 'Could not load captions. Check the track, try again or open a local file.';
        const client = await this._client();
        const themeType = await this._context.settings.getSingle('themeType');

        this._prepareShow();

        return client.updateState({
            open: true,
            isLoading: false,
            showSubSelect: true,
            error,
            themeType: themeType,
        });
    }
}
