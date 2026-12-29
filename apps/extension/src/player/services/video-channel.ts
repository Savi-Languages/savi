import {
    AlertMessage,
    AnkiSettingsToVideoMessage,
    AppBarToggleMessageToVideoMessage,
    AudioTrackSelectedToVideoMessage,
    CardTextFieldValues,
    CopyToVideoMessage,
    FullscreenToggleMessageToVideoMessage,
    HideSubtitlePlayerToggleToVideoMessage,
    MiscSettingsToVideoMessage,
    OffsetToVideoMessage,
    PlayMode,
    PlayModesMessage,
    PostMineAction,
    ReadyToVideoMessage,
    SubtitleModel,
    SubtitleSettingsToVideoMessage,
    SubtitlesToVideoMessage,
    TakeScreenshotToVideoPlayerMessage,
    SubtitlesUpdatedToVideoMessage,
    SaveTokenLocalToVideoMessage,
    IndexedSubtitleModel,
} from '@/lib';
import {
    AnkiSettings,
    MiscSettings,
    SubtitleSettings,
    TokenState,
    TokenStatus,
    extractSubtitleSettings,
} from '@/lib/settings';
import { VideoEvents } from './video/VideoEvents';

export default class VideoChannel extends VideoEvents {
    ready(duration: number, videoFileName?: string) {
        const message: ReadyToVideoMessage = { command: 'ready', duration, videoFileName };
        this.protocol.postMessage(message);
    }

    init() {
        this.protocol.postMessage({ command: 'init' });
    }

    // Return a promise to implement the analogous HTMLMediaElement method
    play(): Promise<void> {
        this.protocol.postMessage({ command: 'play' });
        return new Promise((resolve, reject) => resolve());
    }

    pause() {
        this.protocol.postMessage({ command: 'pause' });
    }

    audioTrackSelected(id: string) {
        const message: AudioTrackSelectedToVideoMessage = { command: 'audioTrackSelected', id: id };
        this.protocol.postMessage(message);
    }

    subtitles(subtitles: SubtitleModel[], subtitleFileNames: string[]) {
        this.protocol.postMessage({
            command: 'subtitles',
            value: subtitles,
            name: subtitleFileNames.length > 0 ? subtitleFileNames[0] : null,
            names: subtitleFileNames,
        } as SubtitlesToVideoMessage);
    }

    saveTokenLocal(token: string, status: TokenStatus, states: TokenState[]) {
        this.protocol.postMessage({
            command: 'saveTokenLocal',
            token,
            status,
            states,
        } as SaveTokenLocalToVideoMessage);
    }

    subtitlesUpdated(subtitles: IndexedSubtitleModel[]) {
        this.protocol.postMessage({
            command: 'subtitlesUpdated',
            subtitles,
        } as SubtitlesUpdatedToVideoMessage);
    }

    offset(offset: number) {
        const message: OffsetToVideoMessage = { command: 'offset', value: offset };
        this.protocol.postMessage(message);
    }

    subtitleSettings(settings: SubtitleSettings) {
        const message: SubtitleSettingsToVideoMessage = {
            command: 'subtitleSettings',
            value: extractSubtitleSettings(settings),
        };
        this.protocol.postMessage(message);
    }

    playModes(playModes: Set<PlayMode>) {
        const message: PlayModesMessage = {
            command: 'playModes',
            playModes: [...playModes],
        };
        this.protocol.postMessage(message);
    }

    hideSubtitlePlayerToggle(hidden: boolean) {
        const message: HideSubtitlePlayerToggleToVideoMessage = {
            command: 'hideSubtitlePlayerToggle',
            value: hidden,
        };
        this.protocol.postMessage(message);
    }

    appBarToggle(hidden: boolean) {
        const message: AppBarToggleMessageToVideoMessage = {
            command: 'appBarToggle',
            value: hidden,
        };
        this.protocol.postMessage(message);
    }

    fullscreenToggle(fullscreen: boolean) {
        const message: FullscreenToggleMessageToVideoMessage = {
            command: 'fullscreenToggle',
            value: fullscreen,
        };
        this.protocol.postMessage(message);
    }

    ankiSettings(settings: AnkiSettings) {
        const {
            ankiConnectUrl,
            ankiConnectApiKey,
            deck,
            noteType,
            sentenceField,
            definitionField,
            audioField,
            imageField,
            wordField,
            sourceField,
            urlField,
            track1Field,
            track2Field,
            track3Field,
            customAnkiFields,
            tags,
            preferMp3,
            audioPaddingStart,
            audioPaddingEnd,
            maxImageWidth,
            maxImageHeight,
            mediaFragmentFormat,
            mediaFragmentTrimStart,
            mediaFragmentTrimEnd,
            mediaFragmentMaxClipLength,
            surroundingSubtitlesCountRadius,
            surroundingSubtitlesTimeRadius,
            ankiFieldSettings,
            customAnkiFieldSettings,
            recordWithAudioPlayback,
        } = settings;
        const message: AnkiSettingsToVideoMessage = {
            command: 'ankiSettings',
            value: {
                ankiConnectUrl,
                ankiConnectApiKey,
                deck,
                noteType,
                sentenceField,
                definitionField,
                audioField,
                imageField,
                wordField,
                sourceField,
                urlField,
                track1Field,
                track2Field,
                track3Field,
                customAnkiFields,
                tags,
                preferMp3,
                audioPaddingStart,
                audioPaddingEnd,
                maxImageWidth,
                maxImageHeight,
                mediaFragmentFormat,
                mediaFragmentTrimStart,
                mediaFragmentTrimEnd,
                mediaFragmentMaxClipLength,
                surroundingSubtitlesCountRadius,
                surroundingSubtitlesTimeRadius,
                ankiFieldSettings,
                customAnkiFieldSettings,
                recordWithAudioPlayback,
            },
        };
        this.protocol.postMessage(message);
    }

    miscSettings(settings: MiscSettings) {
        const {
            themeType,
            videoSubtitleSplitBehavior,
            copyToClipboardOnMine,
            autoPausePreference,
            seekableTracks,
            autoCopyableTracks,
            seekDuration,
            speedChangeStep,
            fastForwardModePlaybackRate,
            keyBindSet,
            rememberSubtitleOffset,
            autoCopyCurrentSubtitle,
            alwaysPlayOnSubtitleRepeat,
            subtitleRegexFilter,
            subtitleRegexFilterTextReplacement,
            subtitleHtml,
            convertNetflixRuby: convertNetflixRuby,
            miningHistoryStorageLimit,
            clickToMineDefaultAction,
            postMiningPlaybackState,
            language,
            lastSubtitleOffset,
            tabName,
            pauseOnHoverMode,
            lastSelectedAnkiExportMode,
            thumbnailPreview,
            subtitleAboveThumbnail,
        } = settings;
        const message: MiscSettingsToVideoMessage = {
            command: 'miscSettings',
            value: {
                themeType,
                videoSubtitleSplitBehavior,
                copyToClipboardOnMine,
                autoPausePreference,
                seekableTracks,
                autoCopyableTracks,
                seekDuration,
                speedChangeStep,
                fastForwardModePlaybackRate,
                keyBindSet,
                rememberSubtitleOffset,
                autoCopyCurrentSubtitle,
                alwaysPlayOnSubtitleRepeat,
                subtitleRegexFilter,
                subtitleRegexFilterTextReplacement,
                subtitleHtml,
                convertNetflixRuby: convertNetflixRuby,
                miningHistoryStorageLimit,
                clickToMineDefaultAction,
                postMiningPlaybackState,
                language,
                lastSubtitleOffset,
                tabName,
                pauseOnHoverMode,
                lastSelectedAnkiExportMode,
                thumbnailPreview,
                subtitleAboveThumbnail,
            },
        };
        this.protocol.postMessage(message);
    }

    alert(message: string, severity: string) {
        const msg: AlertMessage = { command: 'alert', message, severity };
        this.protocol.postMessage(msg);
    }

    copy(
        postMineAction: PostMineAction,
        subtitle?: SubtitleModel,
        surroundingSubtitles?: SubtitleModel[],
        cardTextFieldValues?: CardTextFieldValues
    ) {
        const message: CopyToVideoMessage = {
            command: 'copy',
            postMineAction,
            subtitle,
            surroundingSubtitles,
            ...(cardTextFieldValues ?? {}),
        };
        this.protocol.postMessage(message);
    }

    takeScreenshot() {
        const message: TakeScreenshotToVideoPlayerMessage = { command: 'takeScreenshot' };
        this.protocol.postMessage(message);
    }

    close() {
        this.protocol.postMessage({ command: 'close' });
        this.protocol.close();
        this.readyCallbacks = [];
        this.playCallbacks = [];
        this.pauseCallbacks = [];
        this.currentTimeCallbacks = [];
        this.audioTrackSelectedCallbacks = [];
        this.exitCallbacks = [];
        this.offsetCallbacks = [];
        this.playbackRateCallbacks = [];
        this.popOutToggleCallbacks = [];
        this.copyCallbacks = [];
        this.hideSubtitlePlayerToggleCallbacks = [];
        this.appBarToggleCallbacks = [];
        this.ankiDialogRequestCallbacks = [];
        this.toggleSubtitleTrackInListCallbacks = [];
        this.subtitlesUpdatedCallbacks = [];
        this.loadFilesCallbacks = [];
        this.playModesCallbacks = [];
        this.cardUpdatedDialogCallbacks = [];
        this.cardExportedDialogCallbacks = [];
    }
}
