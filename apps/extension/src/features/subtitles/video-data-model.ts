import { alignTranslations, captionLabel, rememberedCaption } from '@/savi/subtitles/caption-source';
import { VideoData, VideoDataSubtitleTrack, VideoDataUiModel } from '@/lib';
import Binding from '@/services/binding';
import { ExtensionGlobalStateProvider } from '@/services/extension-global-state-provider';

interface TrackChoices {
    autoSelectedTracks: VideoDataSubtitleTrack[];
    completeMatch: boolean;
}

interface VideoDataModelOptions {
    syncedData(): VideoData | undefined;
    matchTracks(): TrackChoices;
    hideTrackPreference(): Promise<boolean>;
    tutorial: boolean;
    context: Binding;
    globalStateProvider: ExtensionGlobalStateProvider;
}

export async function buildVideoDataModel(options: VideoDataModelOptions, additionalFields: Partial<VideoDataUiModel>) {
    const subtitleTrackChoices = options.syncedData()?.subtitles ?? [];
    const subs = options.matchTracks();
    const autoSelectedTracks: VideoDataSubtitleTrack[] = subs.autoSelectedTracks;
    const autoSelectedTrackIds = options.tutorial
        ? // '1' is the ID of the non-empty track in the tutorial
          // See asbplayer-tutorial-page.ts
          ['1', '-', '-']
        : autoSelectedTracks.map((subtitle) => subtitle.id || '-');
    const defaultCheckboxState = !options.tutorial && subs.completeMatch;
    const themeType = await options.context.settings.getSingle('themeType');
    const profilesPromise = options.context.settings.profiles();
    const activeProfilePromise = options.context.settings.activeProfile();
    const globalState = await options.globalStateProvider.get([
        'ftueHasSeenSubtitleTrackSelector',
        'onlineSubtitleSourceConfig',
    ]);
    const hasSeenFtue = globalState.ftueHasSeenSubtitleTrackSelector;
    const onlineSubtitleSourceConfig = globalState.onlineSubtitleSourceConfig;
    const hideRememberTrackPreferenceToggle = options.tutorial || (await options.hideTrackPreference());
    const syncedData = options.syncedData();
    return syncedData
        ? {
              isLoading: syncedData.subtitles === undefined,
              suggestedName: syncedData.basename,
              selectedSubtitle: autoSelectedTrackIds,
              subtitles: subtitleTrackChoices,
              error: syncedData.error,
              defaultCheckboxState: defaultCheckboxState,
              openedFromAsbplayerId: '',
              settings: {
                  themeType: themeType,
                  profiles: await profilesPromise,
                  activeProfile: (await activeProfilePromise)?.name,
              },
              hasSeenFtue,
              hideRememberTrackPreferenceToggle,
              onlineSubtitleSourceConfig,
              ...additionalFields,
          }
        : {
              isLoading: options.context.hasPageScript,
              suggestedName: document.title,
              selectedSubtitle: autoSelectedTrackIds,
              error: '',
              showSubSelect: true,
              subtitles: subtitleTrackChoices,
              defaultCheckboxState: defaultCheckboxState,
              openedFromAsbplayerId: '',
              settings: {
                  themeType: themeType,
                  profiles: await profilesPromise,
                  activeProfile: (await activeProfilePromise)?.name,
              },
              hasSeenFtue,
              hideRememberTrackPreferenceToggle,
              onlineSubtitleSourceConfig,
              ...additionalFields,
          };
}

export function matchAvailableTracks(
    subtitleTrackChoices: VideoDataSubtitleTrack[],
    emptySubtitle: VideoDataSubtitleTrack,
    lastLanguagesSynced: readonly string[]
) {
    let tracks = {
        autoSelectedTracks: [emptySubtitle, emptySubtitle, emptySubtitle],
        completeMatch: false,
    };

    const emptyChoice = lastLanguagesSynced.some((lang) => lang !== '-') === undefined;

    if (!subtitleTrackChoices.length && emptyChoice) {
        tracks.completeMatch = true;
    } else {
        let matches: number = 0;
        for (let i = 0; i < lastLanguagesSynced.length; i++) {
            const language = lastLanguagesSynced[i];
            for (let j = 0; j < subtitleTrackChoices.length; j++) {
                if (language === '-') {
                    matches++;
                    break;
                } else if (
                    language === rememberedCaption(subtitleTrackChoices[j]) ||
                    language === subtitleTrackChoices[j].language
                ) {
                    tracks.autoSelectedTracks[i] = subtitleTrackChoices[j];
                    matches++;
                    break;
                }
            }
        }
        if (matches === lastLanguagesSynced.length) {
            tracks.completeMatch = true;
        }
    }

    const choices = alignTranslations(
        subtitleTrackChoices,
        tracks.autoSelectedTracks.map((t) => t.id)
    );
    tracks.autoSelectedTracks = choices.map((id, i) => {
        const choice = subtitleTrackChoices.find((t) => t.id === id);
        if (!choice && tracks.autoSelectedTracks[i].translationOf) tracks.completeMatch = false;
        return choice ?? emptySubtitle;
    });
    return tracks;
}

export function defaultVideoName(basename: string | undefined, subtitleTrack: VideoDataSubtitleTrack) {
    if (subtitleTrack.url === '-') {
        return basename ?? '';
    }

    if (basename) {
        return `${basename} - ${captionLabel(subtitleTrack)}`;
    }

    return captionLabel(subtitleTrack);
}
