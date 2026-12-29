import { SaviWatchInterest } from '../../savi/watch-review/watch-interest';
import { SaviTargetController } from '@/savi/watch-review/target-controller';
import {
    AnkiUiSavedState,
    AutoPausePreference,
    CopySubtitleMessage,
    cropAndResize,
    ImageCaptureParams,
    PlayMode,
    PostMineAction,
    PostMinePlayback,
    VideoDataUiOpenReason,
    IndexedSubtitleModel,
} from '@/lib';
import { calculateSeekableTracksValue, PauseOnHoverMode, SeekableTracks, SettingsProvider } from '@/lib/settings';
import AnkiUiController from '../../features/mining/anki-ui-controller';
import ControlsController from '../../features/video-controls/controls-controller';
import DragController from '../../features/video-controls/drag-controller';
import { MobileGestureController } from '../../features/video-controls/mobile-gesture-controller';
import { MobileVideoOverlayController } from '../../features/video-controls/mobile-video-overlay-controller';
import NotificationController from '../../features/notifications/notification-controller';
import SubtitleController from '../../features/subtitles/subtitle-controller';
import BulkExportController from '../../features/mining/bulk-export-controller';
import VideoDataSyncController from '@/features/subtitles/video-data-sync-controller';
import AudioRecorder from '../audio-recorder';
import { OffsetAnchor } from '../element-overlay';
import { ExtensionSettingsStorage } from '../extension-settings-storage';
import KeyBindings from '../key-bindings';
import { DictionaryProvider } from '@/lib/dictionary-db/dictionary-provider';
import { ExtensionDictionaryStorage } from '../extension-dictionary-storage';
import { HoveredToken } from '@/lib/subtitle-annotations';
import { v4 as uuidv4 } from 'uuid';
import { SaviCaptureController } from '../../savi/capture/capture-controller';
import { SaviHoverDictionary } from '../../savi/lookup/hover-dict';
import { SaviGlossController } from '../../savi/lookup/gloss';
import { SaviGlossHover } from '../../savi/lookup/gloss-hover';
import { SaviHoverPause } from '../../savi/playback/hover-pause';
import { SaviControlsClearance } from '../../savi/playback/controls-clearance';
import { SaviEncounterReporter } from '../../savi/lookup/encounter-reporter';
import { SaviRecordingGuardBanner } from '../../savi/capture/recording-guard-banner';
import { SaviEngagementReporter } from '../../savi/playback/engagement-reporter';
import { SubtitleSpeechAccumulator } from '../../savi/capture/speech-stats';
import { SaviInteractionClock } from '../../savi/playback/interaction-clock';
import type { LanguageGateVerdict } from '../../savi/subtitles/language-gate';
import { SaviLanguageHush } from '../../savi/subtitles/language-hush';
import { muteSite, siteKeyForUrl } from '../../savi/muted-sites';
import { dismissHushFor } from '../../savi/subtitles/hush-dismissed';
import { getCachedRoamingSettings } from '../../savi/cloud-settings';
import { deriveEpisodeId } from '../../savi/watch-review/episode';
import { SubtitleLanguageContext } from '../../savi/subtitles/subtitle-language-context';
import { RecordingState } from './recording';
import { replaySaviLine, togglePlayMode, seek, play, playNetflix, pause } from './playback';
import { bindVideo, bindControllers, notifyReady, refreshSettings, unbind } from './lifecycle';
import {
    applySaviLanguageGate,
    syncImmersionGloss,
    loadSubtitles,
    updateSubtitles,
    resetSubtitles,
    updateRegisteredVideoSrc,
} from './language';
import { subscribeMedia } from './mediaEvents';
import { subscribeCommands } from './messages';
import {
    takeScreenshot,
    copySubtitle,
    copySubtitleForBulk,
    toggleRecordingMedia,
    prepareScreenshot,
    rerecord,
} from './mining';

const youtube = /(m|www)\.youtube\.com/.test(window.location.host);

export class VideoBinding {
    readonly _fallbackVideoSrc = uuidv4();

    subscribed: boolean = false;

    ankiUiSavedState?: AnkiUiSavedState;
    alwaysPlayOnSubtitleRepeat: boolean;

    _synced: boolean;
    _syncedTimestamp?: number;
    _lastSyncedLocation?: string;

    recordingState: RecordingState = RecordingState.notRecording;
    recordingPostMineAction?: PostMineAction;
    wasPlayingBeforeRecordingMedia?: boolean;
    postMinePlayback: PostMinePlayback = PostMinePlayback.remember;
    seekableTracks: SeekableTracks = calculateSeekableTracksValue([0]);
    recordingMediaStartedTimestamp?: number;
    recordingMediaWithScreenshot: boolean;
    pausedDueToHover = false;
    _playModes: Set<PlayMode> = new Set([PlayMode.normal]);
    _seekDuration = 3;
    _speedChangeStep = 0.1;
    _pendingAutoRepeatTargetTimestamp = 0;

    _resetPendingAutoRepeatTargetTimestamp() {
        this._pendingAutoRepeatTargetTimestamp = 0;
    }

    readonly video: HTMLMediaElement;
    readonly hasPageScript: boolean;
    readonly subtitleController: SubtitleController;
    readonly videoDataSyncController: VideoDataSyncController;
    readonly controlsController: ControlsController;
    readonly dragController: DragController;
    readonly ankiUiController: AnkiUiController;
    readonly notificationController: NotificationController;
    readonly mobileVideoOverlayController: MobileVideoOverlayController;
    readonly mobileGestureController: MobileGestureController;
    readonly keyBindings: KeyBindings;
    readonly dictionary: DictionaryProvider;
    readonly settings: SettingsProvider;
    readonly _audioRecorder = new AudioRecorder();
    readonly bulkExportController: BulkExportController;
    readonly saviCaptureController: SaviCaptureController;
    readonly saviWatchInterest: SaviWatchInterest;
    readonly saviTargetController: SaviTargetController;
    readonly saviHoverDictionary: SaviHoverDictionary;
    readonly saviGlossController: SaviGlossController;
    readonly saviEncounterReporter: SaviEncounterReporter;
    /** Warns that watched lines aren't reaching the daemon (SV-40). Its own
     *  instance rather than the capture controller's guard: encounter
     *  reporting runs whether or not audio capture is on, so the two signals
     *  are independent and must not clear each other. */
    readonly saviDaemonBanner = new SaviRecordingGuardBanner();
    readonly saviSpeechStats = new SubtitleSpeechAccumulator();
    readonly saviEngagementReporter: SaviEngagementReporter;
    readonly saviInteractionClock: SaviInteractionClock;
    readonly saviGlossHover: SaviGlossHover;
    readonly saviHoverPause: SaviHoverPause;
    readonly saviControlsClearance: SaviControlsClearance;
    /** Last language verdict applied, so a re-sync that reaches the same
     *  conclusion doesn't restart the cluster (or re-log) on every poll. */
    _saviLanguageActive = true;
    /** The target language the last verdict was applied FOR. Distinct from the
     *  verdict itself: signing in changes '' → 'fr' without flipping `active`. */
    _saviLanguageApplied = '';
    /** Offered only while the gate is guessing (`unknown`) — see language-hush.ts. */
    /** Whether the gate's latest verdict still WANTS the hush prompt. Read
     *  after the async dismissal check, so a verdict that flipped while that
     *  was in flight cannot resurrect a prompt the gate has since retracted. */
    _saviHushWanted = false;
    readonly saviLanguageHush = new SaviLanguageHush(
        () => {
            // SV-44: site scope, not episode scope. A page whose URL cannot be
            // parsed has no site to mute, so the click is a no-op rather than a
            // silent failure that leaves the button looking broken.
            const siteKey = siteKeyForUrl(window.location.href);
            if (siteKey === undefined) {
                return;
            }
            void muteSite(siteKey).then(() => {
                // Roam the decision. The content script cannot reach the cloud, so
                // the background pushes the list; a failure there is silent by
                // design — the mute already holds on this device.
                void browser.runtime
                    .sendMessage({
                        sender: 'savi-video',
                        message: { command: 'savi-muted-sites-changed' },
                    })
                    .catch(() => {});
                // Keep the language this verdict is about, so the guard in
                // applySaviLanguageGate compares like with like.
                this.applySaviLanguageGate({
                    active: false,
                    reason: 'muted',
                    targetLanguage: this._saviLanguageApplied,
                });
            });
        },
        // The ✕: the user wants savi HERE, so change nothing about the gate and
        // simply stop asking on this site. Without it the prompt is a one-way
        // door — its only answer switches savi off — and it reappears on every
        // video of a site the user has already decided about.
        () => {
            const siteKey = siteKeyForUrl(window.location.href);
            if (siteKey === undefined) {
                return;
            }
            void dismissHushFor(siteKey);
        }
    );

    copyToClipboardOnMine: boolean;
    clickToMineDefaultAction: PostMineAction;
    takeScreenshot: boolean;
    cleanScreenshot: boolean;
    audioPaddingStart: number;
    audioPaddingEnd: number;
    maxImageWidth: number;
    maxImageHeight: number;
    autoPausePreference: AutoPausePreference;
    condensedPlaybackMinimumSkipIntervalMs = 1000;
    fastForwardPlaybackMinimumGapMs = 600;
    fastForwardModePlaybackRate = 2.7;
    imageDelay = 0;
    pauseOnHoverMode: PauseOnHoverMode = PauseOnHoverMode.disabled;
    hoveredToken: HoveredToken;
    recordMedia: boolean;

    playListener?: EventListener;
    pauseListener?: EventListener;
    seekedListener?: EventListener;
    playbackRateListener?: EventListener;
    videoChangeListener?: EventListener;
    canPlayListener?: EventListener;
    mouseMoveListener?: (event: MouseEvent) => void;
    listener?: (message: any, sender: Browser.runtime.MessageSender, sendResponse: (response?: any) => void) => void;
    heartbeatInterval?: NodeJS.Timeout;
    _registeredVideoSrc: string;

    // In the case of firefox, we need to avoid capturing the audio stream more than once,
    // so we keep a reference to the first one we capture here.
    audioStream?: MediaStream;
    audioContext?: AudioContext;
    audioVolumeChangeListener?: () => void;
    currentAudioRecordingRequestId?: string;
    unsubscribeStatisticsSeek?: () => void;
    unsubscribeStatisticsSubtitleMine?: () => void;

    private readonly frameId?: string;
    readonly _subtitleLanguageContext = new SubtitleLanguageContext();

    constructor(video: HTMLMediaElement, hasPageScript: boolean, frameId?: string) {
        this.video = video;
        this._registeredVideoSrc = video.src || this._fallbackVideoSrc;
        this.hasPageScript = hasPageScript;
        this.dictionary = new DictionaryProvider(new ExtensionDictionaryStorage());
        this.settings = new SettingsProvider(new ExtensionSettingsStorage());
        this.subtitleController = new SubtitleController(this, this.dictionary, this.settings);
        this.videoDataSyncController = new VideoDataSyncController(this, this.settings);
        this.controlsController = new ControlsController(video);
        this.dragController = new DragController(video);
        this.keyBindings = new KeyBindings();
        this.ankiUiController = new AnkiUiController();
        this.notificationController = new NotificationController(this);
        this.mobileVideoOverlayController = new MobileVideoOverlayController(this, OffsetAnchor.top);
        this.subtitleController.onOffsetChange = () => this.mobileVideoOverlayController.updateModel();
        this.mobileGestureController = new MobileGestureController(this);
        this.bulkExportController = new BulkExportController(this);
        this.saviCaptureController = new SaviCaptureController({
            video,
            settings: this.settings,
            currentSubtitles: () => this.subtitleController.subtitles,
            replay: (startMs) => replaySaviLine(this, startMs),
            videoSrc: () => this._registeredVideoSrc,
            subtitleFileName: () => this.subtitleFileName(),
            subtitleLanguage: () =>
                this._subtitleLanguageContext.language(
                    this.subtitleController.subtitleFileNames ?? [],
                    window.location.href,
                    document.title
                ),
            notify: (locKey, replacements) => this.subtitleController.notification(locKey, replacements),
        });
        this.saviWatchInterest = new SaviWatchInterest({
            video,
            studyOpen: () => this.saviHoverDictionary.studyOpen,
            replay: (startMs) => replaySaviLine(this, startMs),
            onModeChange: (mode, hideText) => {
                this.saviTargetController?.setImmersionMode(mode);
                this.subtitleController.immersionHideSubtitles = hideText;
                this.subtitleController.refreshCurrentSubtitle = true;
            },
            metadata: () => this.saviCaptureController.targetMetadata(),
            subtitles: () => this.subtitleController.subtitles,
            send: (message) => browser.runtime.sendMessage({ sender: 'savi-video', message }),
        });
        this.saviTargetController = new SaviTargetController({
            video,
            metadata: () => this.saviCaptureController.targetMetadata(),
            subtitles: () => this.subtitleController.subtitles,
            pause: () => this.pause(),
            play: () => {
                void this.play(true);
            },
            send: (message) => browser.runtime.sendMessage({ sender: 'savi-video', message }),
        });
        this.saviHoverDictionary = new SaviHoverDictionary(
            () => this.video,
            () => this.subtitleController.subtitles,
            // A JA hover popup / tap panel showed a word's meaning — recorded
            // as a hover_glossed encounter carrying the shown label (SV-20).
            // This is what makes the Japanese path feed the reviewer.
            (lineText, word, gloss) => this.saviEncounterReporter.noteHoverReveal(lineText, word, gloss),
            // …and how long it stayed up. A reveal held past the Level-2
            // threshold is read as a partial "Again" — nobody looks up a word
            // they can read — so the dwell has to be measured, not assumed.
            (lineText, word) => this.saviEncounterReporter.noteHoverRevealEnd(lineText, word),
            // Mining is collection, not failed recall: withdraw the reveal so
            // adding a card never lapses the card you just added.
            (lineText, word) => this.saviEncounterReporter.noteHoverRetract(lineText, word),
            undefined, // no platform adapter — this binding IS the video
            // The tap panel pauses and resumes THROUGH the binding: on Netflix a
            // raw video.pause()/play() fights the player (see pause/_playNetflix).
            {
                pause: () => this.pause(),
                play: () => void this.play(true),
                pauseAlreadyOwned: () => this.saviHoverPause.hasOwnedPause || this.pausedDueToHover,
            },
            (text) => this.saviWatchInterest.studySelection(text)
        );
        // Glossing (SV-12/13): supplies gloss-ruby HTML to the subtitle controller;
        // a resolved gloss asks the controller to re-render the showing lines. The
        // video + subtitle list let it prefetch translations ahead of the playhead.
        this.saviGlossController = new SaviGlossController(
            this.settings,
            (text) => this.subtitleController.notifyGlossReady(text),
            {
                video: () => this.video,
                subtitles: () => this.subtitleController.subtitles,
            }
        );
        this.subtitleController.saviGloss = this.saviGlossController;
        // Translation labels are mode-dependent; playback ownership is independent.
        this.saviGlossHover = new SaviGlossHover({
            gloss: this.saviGlossController,
            settings: this.settings,
            // For telling real subtitle lines from look-alike overlays (the
            // notification banner shares the subtitle DOM shape).
            subtitles: () => this.subtitleController.subtitles,
            // A revealed hover gloss is an active lookup — recorded on the
            // line's watched encounter as hover_glossed context, with the
            // shown label (SV-20).
            onRevealEnd: (lineText, word) => this.saviEncounterReporter.noteHoverRevealEnd(lineText, word),
            onReveal: (lineText, word, gloss) => {
                this.saviEncounterReporter.noteHoverReveal(lineText, word, gloss);
                // …and it's also the strongest evidence that a PAUSED line is
                // being studied (SV-21). A hover held still emits no further
                // DOM events, so without this an actively-studied line would
                // age into "idle" while the user stares right at it.
                this.saviInteractionClock.note();
            },
        });
        this.saviHoverPause = new SaviHoverPause({
            video: this.video,
            subtitles: () => this.subtitleController.subtitles,
            enabled: () =>
                this._saviLanguageActive &&
                this.pauseOnHoverMode !== PauseOnHoverMode.disabled &&
                !this.subtitleController.immersionHideSubtitles,
            pause: () => this.pause(),
            play: () => void this.play(true),
            overPopup: (x, y) => this.saviHoverDictionary.isOverHoverSurface(x, y),
            resumeOnLeave: () => this.pauseOnHoverMode === PauseOnHoverMode.inAndOut,
            holdOpen: () => this.saviHoverDictionary.panelOpen,
        });
        // Encounter recording (SV-18): every primary-track line that starts
        // showing is posted to the daemon as watch-time exposure, whether or not
        // audio capture is running.
        this.saviEncounterReporter = new SaviEncounterReporter({
            enabled: async () => (await this.settings.get(['saviEncounterRecording'])).saviEncounterRecording,
            targetLanguage: async () => (await getCachedRoamingSettings()).targetLanguage,
            episodeId: () => deriveEpisodeId(window.location.href, document.title),
            // Which words of the line are showing WITH a gloss label — stored
            // as aided exposure (glossed) on the encounters, each with the
            // shown label text (SV-20).
            glossedEntries: (text, track) => this.saviGlossController.glossedEntriesFor(text, track),
            send: (message) => browser.runtime.sendMessage({ sender: 'savi-video', message }),
            // SV-40: a dead daemon must be LOUD. It is the outbox, so a failed
            // send is exposure permanently lost — and it used to vanish into a
            // console.debug, so an entire episode could go uncounted because
            // the desktop app simply wasn't open. Reuses the guard banner.
            onDeliveryFailure: (consecutive) => {
                if (consecutive === 1) {
                    this.saviDaemonBanner.show('daemon-unreachable', () => {});
                }
            },
            onDeliveryRecovered: () => this.saviDaemonBanner.hide(),
            onHeardAcknowledged: (message) => this.saviTargetController.onHeardAcknowledged(message),
        });
        this.subtitleController.onSaviStartedShowing = (subtitle) => {
            this.saviEncounterReporter.report(subtitle);
            // Measured WPM (SV-30): the same shown-cue stream, accrued into the
            // next engagement block's speech stats.
            this.saviSpeechStats.addShownSubtitle(subtitle);
        };
        // Engaged learning time (SV-21). Ticked from the heartbeat below
        // rather than from video events, because the capture controller's
        // video listeners exist ONLY while a capture is recording — and
        // saviCaptureEnabled defaults false, so a user who merely watches
        // would otherwise be invisible.
        this.saviInteractionClock = new SaviInteractionClock();
        this.saviEngagementReporter = new SaviEngagementReporter({
            enabled: async () => (await this.settings.get(['saviEncounterRecording'])).saviEncounterRecording,
            targetLanguage: async () => (await getCachedRoamingSettings()).targetLanguage,
            episodeId: () => deriveEpisodeId(window.location.href, document.title),
            lastInteractionAt: () => this.saviInteractionClock.lastInteractionAt,
            speechStats: () => this.saviSpeechStats.drain(),
            // Session-level environment: auto-gloss labels active for the
            // target language or not. Which words actually got labels is the
            // per-token story the encounters already tell.
            glossMode: () => (this.saviGlossController.glossable ? 'glossed' : 'bare'),
            send: (message) => browser.runtime.sendMessage({ sender: 'savi-video', message }),
        });
        // Rest the subtitles above where the streaming player's control bar
        // appears (they share the same bottom strip and fight over the mouse) —
        // always, not only while it is up, so the text never moves under a
        // hovering cursor when the controls come and go. Runtime-only.
        this.saviControlsClearance = new SaviControlsClearance({
            video: () => this.video,
            applyOffset: (px) => {
                this.subtitleController.bottomSubtitlePositionOffset = px;
                this.subtitleController.refresh();
            },
            currentOffset: () => this.subtitleController.bottomSubtitlePositionOffset,
        });
        this.hoveredToken = new HoveredToken();
        this.recordMedia = true;
        this.takeScreenshot = true;
        this.cleanScreenshot = true;
        this.clickToMineDefaultAction = PostMineAction.showAnkiDialog;
        this.audioPaddingStart = 0;
        this.audioPaddingEnd = 500;
        this.maxImageWidth = 0;
        this.maxImageHeight = 0;
        this.autoPausePreference = AutoPausePreference.atEnd;
        this.copyToClipboardOnMine = false;
        this.alwaysPlayOnSubtitleRepeat = true;
        this.postMinePlayback = PostMinePlayback.remember;
        this._synced = false;
        this.recordingMediaWithScreenshot = false;
        this.frameId = frameId;
    }

    get registeredVideoSrc() {
        return this._registeredVideoSrc;
    }

    get recordingMedia() {
        return this.recordingState !== RecordingState.notRecording;
    }

    get synced() {
        return this._synced;
    }

    get speedChangeStep() {
        return this._speedChangeStep;
    }

    get seekDuration() {
        return this._seekDuration;
    }

    get playModes() {
        return this._playModes;
    }

    togglePlayMode(targetMode: PlayMode) {
        return togglePlayMode(this, targetMode);
    }

    subtitleFileName(track: number = 0) {
        return this.subtitleController.subtitleFileNames?.[track] ?? '';
    }

    get _imageCaptureParams(): ImageCaptureParams {
        const rect = this.video.getBoundingClientRect();

        return {
            maxWidth: this.maxImageWidth,
            maxHeight: this.maxImageHeight,
            rect: {
                left: rect.left,
                top: rect.top,
                width: rect.width,
                height: rect.height,
            },
            frameId: this.frameId,
        };
    }

    get _shouldAutoResumeOnSubtitlesMouseOut() {
        return this.pauseOnHoverMode === PauseOnHoverMode.inAndOut && this.pausedDueToHover && this.video.paused;
    }

    bind() {
        return bindVideo(this);
    }

    applySaviLanguageGate(verdict: LanguageGateVerdict) {
        return applySaviLanguageGate(this, verdict);
    }

    syncImmersionGloss() {
        syncImmersionGloss(this);
    }

    _bind() {
        return bindControllers(this);
    }

    _notifyReady() {
        return notifyReady(this);
    }

    _subscribe() {
        subscribeMedia(this);
        subscribeCommands(this);
    }

    _refreshSettings() {
        return refreshSettings(this);
    }

    unbind() {
        return unbind(this);
    }

    _takeScreenshot() {
        return takeScreenshot(this);
    }

    _copySubtitle(message: CopySubtitleMessage) {
        return copySubtitle(this, message);
    }

    // Public helper for controllers to reuse copy-subtitle flow (e.g., bulk export)
    copySubtitleForBulk(message: CopySubtitleMessage) {
        return copySubtitleForBulk(this, message);
    }

    _toggleRecordingMedia(postMineAction: PostMineAction) {
        return toggleRecordingMedia(this, postMineAction);
    }

    _prepareScreenshot() {
        return prepareScreenshot(this);
    }

    rerecord(start: number, end: number, uiState: AnkiUiSavedState) {
        return rerecord(this, start, end, uiState);
    }

    seek(timestamp: number) {
        return seek(this, timestamp);
    }

    play(internal = false) {
        return play(this, internal);
    }

    _playNetflix() {
        return playNetflix(this);
    }

    pause() {
        return pause(this);
    }

    showVideoDataDialog(openedFromMiningCommand: boolean, fromAsbplayerId?: string) {
        this.videoDataSyncController.show({
            reason: openedFromMiningCommand ? VideoDataUiOpenReason.miningCommand : VideoDataUiOpenReason.userRequested,
            fromAsbplayerId,
        });
    }

    async cropAndResize(tabImageDataUrl: string): Promise<string> {
        const rect = this.video.getBoundingClientRect();
        const maxWidth = this.maxImageWidth;
        const maxHeight = this.maxImageHeight;
        return await cropAndResize(maxWidth, maxHeight, rect, tabImageDataUrl);
    }

    loadSubtitles(
        files: File[],
        flatten: boolean,
        syncWithAsbplayerId?: string,
        language?: string,
        isCurrent: () => boolean = () => true
    ): Promise<boolean> {
        return loadSubtitles(this, files, flatten, syncWithAsbplayerId, language, isCurrent);
    }

    _updateSubtitles(subtitles: IndexedSubtitleModel[], subtitleFileNames: string[]) {
        return updateSubtitles(this, subtitles, subtitleFileNames);
    }

    _resetSubtitles() {
        return resetSubtitles(this);
    }

    _updateRegisteredVideoSrc(src: string) {
        return updateRegisteredVideoSrc(this, src);
    }

    url(start: number, end?: number) {
        if (youtube) {
            const toSeconds = (ms: number) => Math.floor(ms / 1000);
            const videoId = new URLSearchParams(window.location.search).get('v');

            if (videoId !== null) {
                const embedUrl = `https://www.youtube.com/embed/${videoId}?start=${toSeconds(start)}&autoplay=1`;
                return end === undefined ? embedUrl : `${embedUrl}&end=${toSeconds(end)}`;
            }
        }

        return window.location !== window.parent.location ? document.referrer : document.location.href;
    }
}
