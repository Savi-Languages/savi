import {
    ExtensionSyncMessage,
    PlayMode,
    VideoDisappearedMessage,
    VideoToExtensionCommand,
    IndexedSubtitleModel,
} from '@/lib';
import { SubtitleListPreference } from '@/lib/settings';
import { SubtitleReader } from '@/lib/subtitle-reader';
import { isMobile } from '@/lib/device-detection/mobile';
import { shouldShowUpdateAlert } from '../update-alert';
import { bufferToBase64 } from '@/lib/base64';
import { pgsParserWorkerFactory } from '../pgs-parser-worker-factory';
import type { LanguageGateVerdict } from '../../savi/subtitles/language-gate';
import { siteKeyForUrl } from '../../savi/muted-sites';
import { isHushDismissed } from '../../savi/subtitles/hush-dismissed';
import type { VideoBinding } from './VideoBinding';

async function showHushUnlessSuppressed(binding: VideoBinding): Promise<void> {
    const { saviLanguageHushButton } = await binding.settings.get(['saviLanguageHushButton']);
    if (!saviLanguageHushButton) {
        // Hide rather than merely not-show: the setting can be turned off
        // while a prompt is already on screen.
        binding.saviLanguageHush.hide();
        return;
    }
    const siteKey = siteKeyForUrl(window.location.href);
    if (siteKey !== undefined && (await isHushDismissed(siteKey))) {
        return;
    }
    // Re-checked after the awaits: a verdict that flipped while they were
    // in flight must not resurrect a prompt the gate has since retracted.
    if (binding._saviHushWanted) {
        binding.saviLanguageHush.show();
    }
}

export function applySaviLanguageGate(binding: VideoBinding, verdict: LanguageGateVerdict) {
    if (!binding.subscribed) {
        return;
    }

    // Offer the manual hush only while we are guessing. Outside `unknown`
    // the control is either noise (we matched) or moot (savi is already off).
    binding._saviHushWanted = verdict.reason === 'unknown';
    if (binding._saviHushWanted) {
        void showHushUnlessSuppressed(binding);
    } else {
        binding.saviLanguageHush.hide();
    }

    // Idempotent on the VERDICT AND the language it was reached about.
    //
    // SV-38: comparing only `active` made this the third place a sign-in
    // went nowhere. The gate starts optimistic (`_saviLanguageActive =
    // true`), and the video data sync fetches the target language fresh
    // from the cloud — so the first verdict after signing in is
    // `active: true`, identical to the optimistic default, and this
    // returned early without ever re-running `start()`. The cluster stayed
    // armed against the empty language it bound with.
    //
    // Tracking the language too means a signed-out→signed-in transition
    // (`'' → 'fr'`) re-arms even though the verdict never flipped.
    const lang = verdict.targetLanguage ?? '';
    if (verdict.active === binding._saviLanguageActive && lang === binding._saviLanguageApplied) {
        return;
    }
    binding._saviLanguageActive = verdict.active;
    binding._saviLanguageApplied = lang;

    if (!verdict.active) {
        console.info(`[savi language-gate] savi off for this video (${verdict.reason}) — not your learning language`);
        binding.saviGlossController.stop();
        binding.saviGlossHover.stop();
        binding.saviEncounterReporter.stop();
        binding.saviEngagementReporter.stop();
        binding.saviWatchInterest.stop();
        binding.saviTargetController.stop();
        binding.saviHoverDictionary.stop();
        binding.saviControlsClearance.stop();
        binding.saviCaptureController.unbind();
        return;
    }

    console.info(`[savi language-gate] savi on for this video (${verdict.reason})`);
    binding.saviTargetController.start(lang);
    binding.saviWatchInterest.start(lang);
    binding.saviCaptureController.bind();
    binding.saviHoverDictionary.start();
    binding.syncImmersionGloss();
    void binding.saviEncounterReporter.start();
    void binding.saviEngagementReporter.start();
    binding.saviControlsClearance.start();
}

export function syncImmersionGloss(binding: VideoBinding) {
    if (binding._saviLanguageActive) {
        void Promise.all([binding.saviGlossController.start(), binding.saviGlossHover.start()]).then(() => {
            if (!binding._saviLanguageActive) {
                binding.saviGlossController.stop();
                binding.saviGlossHover.stop();
            }
        });
    } else {
        binding.saviGlossController.stop();
        binding.saviGlossHover.stop();
    }
}

export async function loadSubtitles(
    binding: VideoBinding,
    files: File[],
    flatten: boolean,
    syncWithAsbplayerId?: string,
    language?: string,
    isCurrent: () => boolean = () => true,
    translationTracks?: ReadonlySet<number>
): Promise<boolean> {
    if (!isCurrent()) return false;
    const subtitleFileNames = flatten && files.length > 0 ? [files[0].name] : files.map((file) => file.name);
    const beginSubtitleLanguage = () =>
        binding._subtitleLanguageContext.begin(
            language,
            subtitleFileNames,
            window.location.href,
            document.title,
            translationTracks
        );

    const {
        streamingSubtitleListPreference,
        subtitleRegexFilter,
        subtitleRegexFilterTextReplacement,
        rememberSubtitleOffset,
        lastSubtitleOffset,
        subtitleHtml,
        convertNetflixRuby: convertNetflixRuby,
    } = await binding.settings.get([
        'streamingSubtitleListPreference',
        'subtitleRegexFilter',
        'subtitleRegexFilterTextReplacement',
        'rememberSubtitleOffset',
        'lastSubtitleOffset',
        'subtitleHtml',
        'convertNetflixRuby',
    ]);
    if (!isCurrent()) return false;

    const syncWithAsbplayerTab = async (withSyncedAsbplayerOnly: boolean, withAsbplayerId: string | undefined) => {
        const syncMessage: VideoToExtensionCommand<ExtensionSyncMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'sync',
                subtitles: await Promise.all(
                    files.map(async (f) => {
                        const base64 = await bufferToBase64(await f.arrayBuffer());

                        return {
                            name: f.name,
                            base64: base64,
                        };
                    })
                ),
                withSyncedAsbplayerOnly,
                withAsbplayerId,
            },
            src: binding._registeredVideoSrc,
        };
        if (!isCurrent()) return false;
        if (streamingSubtitleListPreference === SubtitleListPreference.app) beginSubtitleLanguage();
        browser.runtime.sendMessage(syncMessage);
        return true;
    };

    switch (streamingSubtitleListPreference) {
        case SubtitleListPreference.noSubtitleList:
            const reader = new SubtitleReader({
                regexFilter: subtitleRegexFilter,
                regexFilterTextReplacement: subtitleRegexFilterTextReplacement,
                subtitleHtml: subtitleHtml,
                convertNetflixRuby: convertNetflixRuby,
                pgsParserWorkerFactory: pgsParserWorkerFactory,
            });
            const offset = rememberSubtitleOffset ? lastSubtitleOffset : 0;
            const subtitles = await reader.subtitles(files, flatten);
            if (!isCurrent()) return false;

            // Start forwarding before the local update. The forwarding path
            // checks the request again after it serializes the files.

            // If target asbplayer is not specified, then sync with any already-synced asbplayer
            // Otherwise, sync with the target asbplayer.

            const withSyncedAsbplayerOnly = syncWithAsbplayerId === undefined;
            syncWithAsbplayerTab(withSyncedAsbplayerOnly, syncWithAsbplayerId);

            beginSubtitleLanguage();
            binding._updateSubtitles(
                subtitles.map((s, index) => ({
                    start: s.start + offset,
                    end: s.end + offset,
                    text: s.text,
                    textImage: s.textImage,
                    track: s.track,
                    index,
                    originalStart: s.start,
                    originalEnd: s.end,
                    tokenization: s.tokenization,
                })),
                subtitleFileNames
            );
            return true;
        case SubtitleListPreference.app:
            return syncWithAsbplayerTab(false, undefined);
    }
    return false;
}

export function updateSubtitles(binding: VideoBinding, subtitles: IndexedSubtitleModel[], subtitleFileNames: string[]) {
    // Commit language alongside the parsed files, so an in-flight load
    // cannot replace the metadata belonging to subtitles still on screen.
    binding._subtitleLanguageContext.commit(subtitleFileNames);
    binding.subtitleController.translationTracks = binding._subtitleLanguageContext.translations(
        subtitleFileNames,
        window.location.href,
        document.title
    );
    binding.subtitleController.refreshCurrentSubtitle = true;
    binding.subtitleController.subtitles = subtitles;
    binding.subtitleController.subtitleFileNames = subtitleFileNames;
    binding.subtitleController.cacheHtml();

    if (!binding._playModes.has(PlayMode.normal) && (!subtitles || subtitles.length === 0)) {
        binding.togglePlayMode(PlayMode.normal);
    }

    let nonEmptyTrackIndex: number[] = [];
    for (let i = 0; i < subtitles.length; i++) {
        if (!nonEmptyTrackIndex.includes(subtitles[i].track)) {
            nonEmptyTrackIndex.push(subtitles[i].track);
        }
    }
    binding.subtitleController.showLoadedMessage(nonEmptyTrackIndex);
    binding.ankiUiSavedState = undefined;
    binding._synced = true;
    binding._syncedTimestamp = Date.now();
    binding._lastSyncedLocation = window.location.href;

    if (subtitles.length > 0) {
        binding.saviCaptureController.onSubtitlesLoaded();
    }

    if (binding.video.paused) {
        binding.mobileVideoOverlayController.show();
    }

    binding.mobileVideoOverlayController.updateModel();

    if (!isMobile && subtitles.length > 0) {
        binding.settings
            .get(['streamingDisplaySubtitles', 'keyBindSet'])
            .then(({ streamingDisplaySubtitles, keyBindSet }) => {
                if (!streamingDisplaySubtitles && keyBindSet.toggleSubtitles.keys) {
                    binding.subtitleController.notification('info.toggleSubtitlesShortcut', {
                        keys: keyBindSet.toggleSubtitles.keys,
                    });
                }
            });
    }

    shouldShowUpdateAlert().then((shouldShowUpdateAlert) => {
        if (shouldShowUpdateAlert) {
            binding.notificationController.updateAlert(browser.runtime.getManifest().version);
        }
    });
}

export function resetSubtitles(binding: VideoBinding) {
    binding.saviCaptureController.onSubtitlesReset();
    binding.subtitleController.reset();
    binding.ankiUiSavedState = undefined;
    binding._synced = false;
    binding._syncedTimestamp = undefined;
    binding._lastSyncedLocation = undefined;
    binding.mobileVideoOverlayController.disposeOverlay();
}

export function updateRegisteredVideoSrc(binding: VideoBinding, src: string) {
    if (src === binding._registeredVideoSrc) return;
    notifyVideoDisappeared(binding, binding._registeredVideoSrc);
    binding._registeredVideoSrc = src;
}

export function notifyVideoDisappeared(binding: VideoBinding, src: string | undefined) {
    if (src === undefined) return;
    const command: VideoToExtensionCommand<VideoDisappearedMessage> = {
        sender: 'asbplayer-video',
        message: {
            command: 'video-disappeared',
        },
        src,
    };
    browser.runtime.sendMessage(command);
}
