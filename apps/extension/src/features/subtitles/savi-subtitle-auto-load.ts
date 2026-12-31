import { captionLanguage } from '@/savi/subtitles/caption-source';
import { VideoData, VideoDataSubtitleTrack } from '@/lib';
import { SettingsProvider } from '@/lib/settings';

import Binding from '@/services/binding';
import { currentPageDelegate } from '@/services/pages';
import {
    parseShowQuery,
    primarySubtag,
    selectNativeTrack,
    selectTrackForLanguage,
    subtitleLanguageForVideo,
} from '@/savi/subtitles/track-select';
import { decideLanguageGate } from '@/savi/subtitles/language-gate';
import { titlesOverlap } from '@/savi/subtitles/subtitle-relevance';
import { mutedEpisodes } from '@/savi/watch-review/muted-episodes';
import { mutedSites, siteKeyForUrl } from '@/savi/muted-sites';
import { deriveEpisodeId } from '@/savi/watch-review/episode';

import { type ParsedVideoName } from '@/savi/watch-review/local-video';
import { getCachedRoamingSettings, SaviRoamingSettings } from '@/savi/cloud-settings';
import {
    SaviCommand,
    SaviOpenSubtitlesFetchMessage,
    SaviOpenSubtitlesFetchResponse,
    SaviRoamingSettingsMessage,
    SaviRoamingSettingsResponse,
} from '@/savi/messages';

export interface OpenSubtitlesLoadOptions {
    query: string;
    seasonNumber?: number;
    episodeNumber?: number;
    language: string;
    verifyAgainstQuery: boolean;
}

interface AutoLoadPorts {
    context: Binding;
    settings: SettingsProvider;
    syncedData(): VideoData | undefined;
    lastLanguage(slot: number): string | undefined;
    localVideo(): ParsedVideoName | undefined;
    syncData(tracks: VideoDataSubtitleTrack[], language?: string): Promise<boolean>;
    loadOpenSubtitles(options: OpenSubtitlesLoadOptions): Promise<boolean>;
    rememberLanguages(languages: string[]): Promise<void>;
    downloadGuard(): () => boolean;
}

export async function saviRoamingSettings(): Promise<SaviRoamingSettings> {
    try {
        const command: SaviCommand<SaviRoamingSettingsMessage> = {
            sender: 'savi-video',
            message: { command: 'savi-roaming-settings' },
        };
        const response = (await browser.runtime.sendMessage(command)) as SaviRoamingSettingsResponse | undefined;

        if (response && typeof response.targetLanguage === 'string') {
            return {
                targetLanguage: response.targetLanguage,
                nativeLanguage: response.nativeLanguage ?? '',
                openSubtitlesApiKey: response.openSubtitlesApiKey ?? '',
                mutedSites: response.mutedSites ?? [],
            };
        }
    } catch (e) {
        // No background / offline — fall back to the cache.
    }

    return await getCachedRoamingSettings();
}

export class SaviSubtitleAutoLoad {
    constructor(private readonly ports: AutoLoadPorts) {}

    /**
     * Decide whether savi should run on this video at all (SV-41), and apply it.
     *
     * Runs BEFORE the auto-load attempt: when the answer is no, there is nothing
     * to load either — savi should leave the page alone entirely.
     *
     * The judgement uses the SPOKEN language (`spokenLanguage`, from YouTube's
     * asr caption track), never the list of available subtitle tracks. YouTube
     * offers auto-translated tracks in many languages, so "a Spanish track
     * exists" is true for most English videos and is exactly the false signal
     * that made savi switch itself on over English speech.
     */
    private async _applySaviLanguageGate(targetLanguage: string, inferredAudioLanguage?: string): Promise<boolean> {
        try {
            const episodeId = deriveEpisodeId(window.location.href, document.title);
            const verdict = decideLanguageGate({
                spokenLanguage: inferredAudioLanguage ?? this.ports.syncedData()?.spokenLanguage,
                targetLanguage,
                episodeId,
                mutedEpisodes: await mutedEpisodes(),
                siteKey: siteKeyForUrl(window.location.href),
                mutedSites: await mutedSites(),
            });
            this.ports.context.applySaviLanguageGate?.(verdict);
            return verdict.active;
        } catch (e) {
            // Fail open, loudly. A broken gate must never be the reason savi
            // went quiet — that failure is invisible to the user and costs real
            // exposure, which is the whole reason this gate fails open by design.
            console.warn('[savi language-gate] gate failed, leaving savi on', e);
            return true;
        }
    }

    async tryCurrent(): Promise<boolean> {
        try {
            if (!(await this.ports.settings.getSingle('saviAutoLoadSubtitles'))) {
                console.info('[savi auto-load] disabled in Settings → Savi');
                return false;
            }

            const roaming = await saviRoamingSettings();
            const { openSubtitlesApiKey } = roaming;
            const targetLanguage =
                subtitleLanguageForVideo(roaming.targetLanguage, this.ports.syncedData()?.audioLanguage) ||
                subtitleLanguageForVideo(roaming.targetLanguage, this.ports.syncedData()?.spokenLanguage);
            if (!roaming.targetLanguage.trim() && targetLanguage) {
                console.info('[savi auto-load] using audio language %s for this video (no target set)', targetLanguage);
            }

            // The SV-41 gate runs FIRST and decides from the SPOKEN language
            // alone. It must stay independent of the native line below: a
            // native-language subtitle track existing on an English video is
            // exactly the "a track exists" false signal the gate was built to
            // ignore, so the second line never gets a vote on whether savi runs.
            if (
                !(await this._applySaviLanguageGate(
                    targetLanguage,
                    roaming.targetLanguage.trim() ? undefined : targetLanguage || undefined
                ))
            ) {
                return false;
            }
            // Tolerate a settings object without the key: a cache written by a
            // build older than the native line has no `nativeLanguage`, and
            // letting that throw here would be swallowed by the catch below and
            // reported as "auto-load failed" — silently costing the user their
            // subtitles entirely over an optional second line.
            const nativeLanguage = roaming.nativeLanguage ?? '';
            const detected = this.ports.syncedData()?.subtitles ?? [];
            const detectedLangs = detected.map((s) => s.language ?? '?');

            if (targetLanguage.trim().length === 0) {
                console.info(
                    '[savi auto-load] no target language set and audio language unknown — ' +
                        'choose a target in Settings → Savi (detected tracks: %s)',
                    detectedLangs.join(', ') || 'none yet'
                );
                return false;
            }

            // Path A: the streaming player's own track in the target language.
            const track = selectTrackForLanguage(
                this.ports.syncedData()?.subtitles,
                targetLanguage,
                this.ports.lastLanguage(0)
            );

            if (track !== undefined) {
                // The native line rides along when one is configured and the site
                // has it. Target stays FIRST: asbplayer renders in array order and
                // treats track 0 as the mining source, so flipping these would mine
                // the translation instead of the language being learned.
                const candidate = selectNativeTrack(
                    this.ports.syncedData()?.subtitles,
                    nativeLanguage,
                    targetLanguage,
                    track
                );
                // A native language preference alone does not opt the learner
                // into YouTube machine translation. Respect a saved choice.
                const nativeTrack =
                    candidate?.translationOf &&
                    candidate.language?.toLowerCase() !== this.ports.lastLanguage(1)?.toLowerCase()
                        ? undefined
                        : candidate;

                if (nativeTrack !== undefined) {
                    console.info(
                        '[savi auto-load] loading "%s" (%s) for target %s + "%s" (%s) as the native line',
                        track.label,
                        track.language,
                        targetLanguage,
                        nativeTrack.label,
                        nativeTrack.language
                    );
                } else {
                    console.info(
                        '[savi auto-load] loading "%s" (%s) for target %s%s',
                        track.label,
                        track.language,
                        targetLanguage,
                        nativeLanguage.trim().length === 0
                            ? ''
                            : ` — no ${nativeLanguage} track among [${detectedLangs.join(', ') || 'none'}]` +
                                  ' for the native line'
                    );
                }

                const loaded = await this.ports.syncData(
                    nativeTrack === undefined ? [track] : [track, nativeTrack],
                    targetLanguage
                );

                if (!loaded) {
                    return false;
                }

                if (roaming.targetLanguage.trim()) {
                    await this._rememberSaviLanguageForCapture(targetLanguage);
                }
                return true;
            }

            // Path B: OpenSubtitles fallback — only when the user configured a key.
            if (openSubtitlesApiKey.trim().length > 0) {
                console.info(
                    '[savi auto-load] no %s track among [%s] — trying OpenSubtitles',
                    targetLanguage,
                    detectedLangs.join(', ') || 'none'
                );
                const loaded = await this._trySaviOpenSubtitlesFallback(targetLanguage);

                if (loaded && roaming.targetLanguage.trim()) {
                    await this._rememberSaviLanguageForCapture(targetLanguage);
                }

                return loaded;
            }

            console.info(
                '[savi auto-load] no %s track among [%s], and no OpenSubtitles key set — add one in Savi Settings',
                targetLanguage,
                detectedLangs.join(', ') || 'none'
            );
            return false;
        } catch (e) {
            console.error('[savi auto-load] failed', e);
            return false;
        }
    }

    // savi capture reads the episode language from streamingLastLanguagesSynced
    // (see src/savi/capture/capture-controller.ts) — the same place the picker's
    // "remember track choices" writes it. An auto-load never opens the picker, so
    // record the target language here too, or a captured episode would reach the
    // daemon with no language and skip tokenization. Best-effort: the subtitle is
    // already loaded, so a failed write must not fail the auto-load.
    private async _rememberSaviLanguageForCapture(language: string) {
        try {
            const trimmed = language.trim();

            if (trimmed.length === 0) {
                return;
            }

            const saved = this.ports.lastLanguage(0);
            const lang = captionLanguage(saved);
            // A successful auto-load must not erase the learner's source and
            // translation choices, even when this video only has a fallback.
            if (lang && saved !== lang && primarySubtag(lang) === primarySubtag(trimmed)) return;
            await this.ports.rememberLanguages([trimmed]);
        } catch (e) {
            // Auto-load already succeeded; remembering the language is best-effort.
        }
    }

    private async _trySaviOpenSubtitlesFallback(targetLanguage: string): Promise<boolean> {
        // OpenSubtitles is a FILM/TV database. YouTube titles are not in it, so
        // every search is a fuzzy miss that still returns its nearest match —
        // which is how a comedy song loaded an unrelated film's subtitles. Skip
        // the whole path there rather than pay an API call to be wrong.
        const pageDelegate = await currentPageDelegate();
        if (pageDelegate?.config.key === 'youtube') {
            console.info('[savi auto-load] skipping OpenSubtitles on YouTube (not a film/TV catalogue)');
            return false;
        }

        const { query, seasonNumber, episodeNumber } = this._openSubtitlesQuery();

        if (query.trim().length === 0) {
            return false;
        }

        return await this.ports.loadOpenSubtitles({
            query,
            seasonNumber,
            episodeNumber,
            language: targetLanguage,
            // Automatic search: the query is our guess, so the result has to be
            // checked against it.
            verifyAgainstQuery: true,
        });
    }

    /**
     * What to ask OpenSubtitles for. Prefers the filename parse on a local
     * video (SV-44) — it already separated title from season/episode and knows
     * the release year — and otherwise re-reads the site's basename, which is
     * all a streaming page gives us.
     */
    private _openSubtitlesQuery(): { query: string; seasonNumber?: number; episodeNumber?: number } {
        const local = this.ports.localVideo();

        if (local !== undefined && local.title.trim().length > 0) {
            return {
                query: local.title,
                seasonNumber: local.seasonNumber,
                episodeNumber: local.episodeNumber,
            };
        }

        return parseShowQuery(this.ports.syncedData()?.basename ?? document.title);
    }

    /**
     * Search OpenSubtitles and load the best result. Shared by the automatic
     * auto-load and the picker's manual search (SV-44).
     *
     * `verifyAgainstQuery` is the difference between the two. The search is
     * fuzzy and never returns "nothing" — given a title it does not have, it
     * returns its nearest match — so an AUTOMATIC search must check the result
     * against what it asked for, or a wrong-but-plausible subtitle gets loaded
     * and every line of it feeds glossing and counts as exposure. A MANUAL
     * search is the user telling us what this is, so the same check would be
     * us overriding them with a worse guess; there it stays off.
     */
    async fetchAndLoadOpenSubtitles({
        query,
        seasonNumber,
        episodeNumber,
        language,
        verifyAgainstQuery,
    }: OpenSubtitlesLoadOptions): Promise<boolean> {
        const isCurrent = this.ports.downloadGuard();
        const command: SaviCommand<SaviOpenSubtitlesFetchMessage> = {
            sender: 'savi-video',
            message: {
                command: 'savi-opensubtitles-fetch',
                query,
                languages: primarySubtag(language),
                seasonNumber,
                episodeNumber,
            },
        };

        const response = (await browser.runtime.sendMessage(command)) as SaviOpenSubtitlesFetchResponse | undefined;

        if (!isCurrent() || !response?.ok || !response.content) {
            return false;
        }

        if (verifyAgainstQuery && !titlesOverlap(query, response.name)) {
            console.info(
                '[savi auto-load] discarding unrelated OpenSubtitles result "%s" for "%s"',
                response.name ?? '(unnamed)',
                query
            );
            return false;
        }

        const name = /\.(srt|ass|ssa|vtt)$/i.test(response.name ?? '') ? response.name! : `${query}.srt`;
        const loaded = await this.ports.context.loadSubtitles(
            [new File([response.content], name)],
            false,
            undefined,
            language,
            isCurrent
        );
        return loaded && isCurrent();
    }
}
