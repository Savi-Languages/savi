import { AnkiExportMode, AutoPausePreference, PostMineAction, PostMinePlayback, SubtitleHtml } from '../model';
import { type AnkiSettings, ankiSettingsKeys } from './model/anki';
import { type SubtitleSettings, subtitleSettingsKeys, SubtitleListPreference } from './model/subtitles';
import type { DictionarySettings } from './model/dictionary';
export {
    DictionaryTokenSource,
    dictionaryTokenSourcePriority,
    type AnkiSource,
    isAnkiSource,
    type ExternalWordSource,
    isExternalWordSource,
    externalWordSourcePriority,
    type WordSource,
    isWordSource,
    TokenMatchStrategy,
    TokenMatchStrategyPriority,
    TokenStyling,
    TokenStatus,
    getFullyKnownTokenStatus,
    isTokenStatusKnown,
    type TokenStatusConfig,
    compareTokenStatusConfigField,
    areTokenStatusConfigsEqual,
    type TokenAnnotationTriggerOptions,
    type TokenAnnotationConfigOptions,
    type TokenAnnotationConfig,
    type TokenAnnotationStyleValues,
    tokenAnnotationStyleValues,
    type TokenAnnotationConfigs,
    type TokenAnnotationConfigTarget,
    compareTokenAnnotationTriggerOptionsField,
    areTokenAnnotationTriggerOptionsEqual,
    compareTokenAnnotationConfigOptionsField,
    areTokenAnnotationConfigOptionsEqual,
    compareTokenAnnotationConfigField,
    areTokenAnnotationConfigEqual,
    compareTokenAnnotationConfigsField,
    areTokenAnnotationConfigsEqual,
    TokenState,
    ApplyStrategy,
    TokenReadingAnnotation,
    TokenFrequencyAnnotation,
    dictionaryTrackEnabled,
    dictionaryStatusCollectionEnabled,
    getEnabledAnnotations,
    type EnabledAnnotations,
    getEnabledAnnotationsForHover,
    shouldUseAnnotation,
    type DictionaryTrack,
    type DictionarySettings,
    compareDTField,
    areDictionaryTracksEqual,
} from './model/dictionary';
export {
    textSubtitleSettingsKeys,
    subtitleSettingsKeys,
    type CustomStyle,
    type TextSubtitleSettings,
    type SubtitleSettings,
    type SubtitleAlignment,
    SubtitleListPreference,
} from './model/subtitles';
export {
    type AnkiSettingsFieldKey,
    type MediaFragmentFormatSetting,
    type AnkiSettings,
    type AnkiField,
    type AnkiFieldSettings,
    type CustomAnkiFieldSettings,
    ankiSettingsKeys,
} from './model/anki';

export enum PauseOnHoverMode {
    disabled = 0,
    inAndOut = 1,
    inNotOut = 2,
}

export enum VideoSubtitleSplitBehavior {
    rememberSplitPosition = 'rememberSplitPosition',
    autoMaximizeVideo = 'autoMaximizeVideo',
}

// Bitsets - if the nth bit is 1 then the nth track is "seekable" where "seekable"
// means that the track is eligible for seeking, and automatic play mode behaviors
export type SeekableTracks = number;
// Bitset - same as above
export type AutoCopyableTracks = number;

export interface MiscSettings {
    readonly themeType: 'dark' | 'light';
    readonly videoSubtitleSplitBehavior: VideoSubtitleSplitBehavior;
    readonly copyToClipboardOnMine: boolean;
    readonly autoPausePreference: AutoPausePreference;
    readonly seekableTracks: SeekableTracks;
    readonly autoCopyableTracks: AutoCopyableTracks;
    readonly seekDuration: number;
    readonly speedChangeStep: number;
    readonly fastForwardModePlaybackRate: number;
    readonly keyBindSet: KeyBindSet;
    readonly rememberSubtitleOffset: boolean;
    readonly autoCopyCurrentSubtitle: boolean;
    readonly alwaysPlayOnSubtitleRepeat: boolean;
    readonly subtitleHtml: SubtitleHtml;
    readonly subtitleRegexFilter: string;
    readonly subtitleRegexFilterTextReplacement: string;
    readonly convertNetflixRuby: boolean;
    readonly miningHistoryStorageLimit: number;
    readonly language: string;
    readonly clickToMineDefaultAction: PostMineAction;
    readonly postMiningPlaybackState: PostMinePlayback;
    readonly lastSubtitleOffset: number;
    readonly lastSelectedAnkiExportMode: AnkiExportMode;
    readonly tabName: string;
    readonly pauseOnHoverMode: PauseOnHoverMode;
    readonly subtitleAboveThumbnail: boolean;
    readonly thumbnailPreview: boolean;
}

const isIncludedInBitset = (bitset: number, value: number) => ((bitset >> value) & 1) > 0;
const newBitset = (values: number[]) => {
    let val: number = 0;
    for (const i of values) {
        val |= 1 << i;
    }
    return val;
};
const updateBitset = (bitset: number, value: number, add: boolean) => {
    if (add) {
        return bitset | (1 << value);
    }
    return bitset & ~(1 << value);
};

export const isTrackSeekable = (seekable: SeekableTracks, track: number) => isIncludedInBitset(seekable, track);
export const calculateSeekableTracksValue = (trackIndices: number[]): SeekableTracks => newBitset(trackIndices);
export const updateSeekableTracksValue = (seekableTracks: SeekableTracks, trackIndex: number, add: boolean) =>
    updateBitset(seekableTracks, trackIndex, add);

export const isTrackAutoCopyable = (autoCopyableTracks: AutoCopyableTracks, track: number) =>
    isIncludedInBitset(autoCopyableTracks, track);
export const calculateAutoCopyableTracksValue = (trackIndices: number[]): AutoCopyableTracks => newBitset(trackIndices);
export const updateAutoCopyableTracksValue = (
    autoCopyableTracks: AutoCopyableTracks,
    trackIndex: number,
    add: boolean
) => updateBitset(autoCopyableTracks, trackIndex, add);

export const extractAnkiSettings = <T extends AnkiSettings>(settings: T): AnkiSettings => {
    return Object.fromEntries(ankiSettingsKeys.map((k) => [k, settings[k]])) as unknown as AnkiSettings;
};

export const extractSubtitleSettings = (settings: SubtitleSettings): SubtitleSettings => {
    return Object.fromEntries(subtitleSettingsKeys.map((key) => [key, settings[key]])) as unknown as SubtitleSettings;
};

export interface KeyBind {
    readonly keys: string;
}

export interface KeyBindSet {
    readonly togglePlay: KeyBind;
    readonly toggleAutoPause: KeyBind;
    readonly toggleCondensedPlayback: KeyBind;
    readonly toggleFastForwardPlayback: KeyBind;
    readonly toggleSubtitles: KeyBind;
    readonly toggleVideoSubtitleTrack1: KeyBind;
    readonly toggleVideoSubtitleTrack2: KeyBind;
    readonly toggleVideoSubtitleTrack3: KeyBind;
    readonly toggleAsbplayerSubtitleTrack1: KeyBind;
    readonly toggleAsbplayerSubtitleTrack2: KeyBind;
    readonly toggleAsbplayerSubtitleTrack3: KeyBind;
    readonly unblurAsbplayerTrack1: KeyBind;
    readonly unblurAsbplayerTrack2: KeyBind;
    readonly unblurAsbplayerTrack3: KeyBind;
    readonly seekBackward: KeyBind;
    readonly seekForward: KeyBind;
    readonly seekToPreviousSubtitle: KeyBind;
    readonly seekToNextSubtitle: KeyBind;
    readonly seekToBeginningOfCurrentSubtitle: KeyBind;
    readonly adjustOffsetToPreviousSubtitle: KeyBind;
    readonly adjustOffsetToNextSubtitle: KeyBind;
    readonly decreaseOffset: KeyBind;
    readonly increaseOffset: KeyBind;
    readonly resetOffset: KeyBind;
    readonly decreasePlaybackRate: KeyBind;
    readonly increasePlaybackRate: KeyBind;
    readonly toggleSidePanel: KeyBind;
    readonly toggleRepeat: KeyBind;
    readonly moveBottomSubtitlesUp: KeyBind;
    readonly moveBottomSubtitlesDown: KeyBind;
    readonly moveTopSubtitlesUp: KeyBind;
    readonly moveTopSubtitlesDown: KeyBind;
    readonly markHoveredToken5: KeyBind;
    readonly markHoveredToken4: KeyBind;
    readonly markHoveredToken3: KeyBind;
    readonly markHoveredToken2: KeyBind;
    readonly markHoveredToken1: KeyBind;
    readonly markHoveredToken0: KeyBind;
    readonly toggleHoveredTokenIgnored: KeyBind;
    readonly openStatistics: KeyBind;

    // Bound from Chrome if extension is installed
    readonly copySubtitle: KeyBind;
    readonly ankiExport: KeyBind;
    readonly updateLastCard: KeyBind;
    readonly exportCard: KeyBind;
    readonly takeScreenshot: KeyBind;
    readonly toggleRecording: KeyBind;
}

export interface WebSocketClientSettings {
    readonly webSocketServerUrl: string;
    readonly webSocketClientEnabled: boolean;
}

// Savi integration: streaming-capture daemon connection (see src/savi)
export interface SaviSettings {
    readonly saviStudyToolbar: boolean;
    readonly saviCaptureEnabled: boolean;
    readonly saviDaemonUrl: string;
    readonly saviDaemonToken: string;
    readonly saviHideNativeSubtitles: boolean;
    // Warn (loud button + banner + chime) when a video is playing but recording
    // is OFF — e.g. a reload silently dropped it. See src/savi/recording-guard.
    readonly saviRecordingGuard: boolean;
    // AI context-aware word segmentation in the hover dictionary (resolves
    // でも-conjunction vs で+も, は-topic vs 葉, …). Opt-in; runs on savi's cloud
    // AI (SV-16), so it needs you signed in — no local key.
    readonly saviAiSegmentation: boolean;
    // Show the in-page "Don't use Savi on this site" button while the language
    // gate is guessing (SV-41/44). ON by default, but only because the trap it
    // was briefly turned off for has been dismantled.
    //
    // The trap: on sites that never expose a spoken language (Netflix)
    // "guessing" is the permanent state, so the button sits bottom-right of
    // every episode as a one-tap site-wide off switch. That cost a real
    // accidental mute of all of netflix.com — and the undo, which lives in
    // Settings, showed an EMPTY list, because it read storage once on mount and
    // because a sync bug was overwriting the list outright.
    //
    // Both halves of that are now fixed (a live storage.onChanged refresh; the
    // list always rendered, with an empty state; the overwrite gone), and the
    // prompt itself grew a ✕ that declines it per-site instead of only ever
    // offering to switch savi off. So the button is offered again by default,
    // and turning it off is a preference rather than damage control. The mute
    // stays fully supported either way; this only governs the button.
    readonly saviLanguageHushButton: boolean;
    // Auto-load the streaming player's own subtitle track in the learner's target
    // language (SV-8), and fall back to an OpenSubtitles search when it has none.
    // The target language + OpenSubtitles key are account-roaming (see
    // src/savi/cloud-settings.ts), not stored here.
    readonly saviAutoLoadSubtitles: boolean;
    // Show a small translation label above each not-yet-known target-language
    // word in the subtitles (SV-12/13). Context-aware DeepL via savi's cloud, so
    // it needs you signed in. Space-delimited languages only (e.g. Spanish).
    readonly saviGlossing: boolean;
    // Translate Spotify transcript/caption lines into the account's native
    // language. Explicit opt-in because each uncached line uses cloud AI.
    readonly saviSpotifyTranslations: boolean;
    /** How long to keep a subtitle on screen past its cue end while the next
     *  cue hasn't started. -1 (default) holds until the next cue; 0 disables;
     *  a positive value caps it in ms. See savi/hold-subtitle.ts. */
    readonly saviHoldSubtitleMs: number;
    readonly saviTranslationDisplay: 'always' | 'paused' | 'off';
    // On-demand hover glossing: hover a subtitle word to reveal its translation
    // above it (any word, incl. known ones), and hold the line (pause) at its end
    // while the cursor is on the subtitle, resuming on mouse-out. Glossable
    // (non-Japanese) languages only; requires sign-in like the rest of glossing.
    readonly saviHoverGloss: boolean;
    // Base URL of the savi cloud the extension reads roaming settings from.
    readonly saviCloudUrl: string;
    // Record each displayed target-language subtitle line to the daemon as a
    // watch-time word-exposure event (SV-18). Independent of audio recording —
    // exposure counts even when no audio is captured.
    readonly saviEncounterRecording: boolean;
    // Ask the daemon to record audio (its own system tap) during capture
    // sessions (SV-18). Off → sessions still capture subtitles and finish as
    // transcript-only episodes. Takes effect on the next capture.
    readonly saviAudioRecording: boolean;
}

export type ChromeBoundKeyBindName =
    | 'copySubtitle'
    | 'ankiExport'
    | 'updateLastCard'
    | 'updateSelectedCard'
    | 'exportCard'
    | 'takeScreenshot';

export interface PageConfig {
    hostRegex: string;
    syncAllowedAtPath?: string;
    syncAllowedAtHash?: string;
    searchShadowRootsForVideoElements?: boolean;
    allowVideoElementsWithBlankSrc?: boolean;
    autoSyncEnabled?: boolean;
    autoSyncVideoSrc?: string;
    autoSyncElementId?: string;
    ignoreVideoElementsClass?: string;
}

export interface SettingsFormPageConfig extends PageConfig {
    faviconUrl: string;
}

export type MutablePageConfig = Omit<PageConfig, 'hostRegex'>;

export interface Page {
    overrides?: Partial<MutablePageConfig>;
    additionalHosts?: string[];
}

export interface YoutubePage extends Page {
    targetLanguages?: string[];
}

export interface PageSettings {
    netflix: Page;
    youtube: YoutubePage;
    tver: Page;
    bandaiChannel: Page;
    amazonPrime: Page;
    hulu: Page;
    huluJp: Page;
    disneyPlus: Page;
    appsDisneyPlus: Page;
    unext: Page;
    viki: Page;
    embyJellyfin: Page;
    twitch: Page;
    osnPlus: Page;
    bilibili: Page;
    nrktv: Page;
    plex: Page;
    yleAreena: Page;
    hboMax: Page;
    stremio: Page;
    cijapanese: Page;
    iwanttfc: Page;
    svtplay: Page;
    urplay: Page;
    archive: Page;
}

export interface StreamingVideoSettings {
    readonly streamingAppUrl: string;
    readonly streamingDisplaySubtitles: boolean;
    readonly streamingRecordMedia: boolean;
    readonly streamingTakeScreenshot: boolean;
    readonly streamingCleanScreenshot: boolean;
    readonly streamingCropScreenshot: boolean;
    readonly streamingSubsDragAndDrop: boolean;
    readonly streamingAutoSync: boolean;
    readonly streamingAutoSyncPromptOnFailure: boolean;
    // Last language selected in subtitle track selector, keyed by domain
    // Used to auto-selecting a language in subtitle track selector, if it's available
    readonly streamingLastLanguagesSynced: { [key: string]: string[] };
    readonly streamingCondensedPlaybackMinimumSkipIntervalMs: number;
    readonly streamingScreenshotDelay: number;
    readonly streamingSubtitleListPreference: SubtitleListPreference;
    readonly streamingEnableOverlay: boolean;
    readonly streamingPages: PageSettings;
}

export type KeyBindName = keyof KeyBindSet;

export interface AsbplayerSettings
    extends MiscSettings,
        AnkiSettings,
        SubtitleSettings,
        DictionarySettings,
        StreamingVideoSettings,
        WebSocketClientSettings,
        SaviSettings {
    readonly subtitlePreview: string;
}

const keyBindNameMap: any = {
    'copy-subtitle': 'copySubtitle',
    'copy-subtitle-with-dialog': 'ankiExport',
    'update-last-card': 'updateLastCard',
    'update-selected-card': 'updateSelectedCard',
    'export-card': 'exportCard',
    'take-screenshot': 'takeScreenshot',
    'toggle-recording': 'toggleRecording',
    'toggle-video-select': 'selectSubtitleTrack',
};

export function chromeCommandBindsToKeyBinds(chromeCommands: { [key: string]: string | undefined }) {
    const keyBinds: { [key: string]: string | undefined } = {};

    for (const commandName of Object.keys(chromeCommands)) {
        keyBinds[keyBindNameMap[commandName]] = chromeCommands[commandName];
    }

    return keyBinds;
}
