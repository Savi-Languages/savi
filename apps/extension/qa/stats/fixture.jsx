import { createRoot } from 'react-dom/client';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import english from '../../public/asbplayer-locales/en.json';
import { defaultSettings } from '@/lib/settings/settings-provider';
import { createTheme } from '@/lib/theme';
import Statistics from '@/ui/components/Statistics';
import ExtensionTheme from '@/ui/components/ExtensionTheme';
import { notifyStudyChange } from '@/savi/watch-review/study-changes';
import { openSaved } from '@/services/binding/open-saved';
import { seekWithNudge } from '@/lib/util/util';
import { SaviEngagementReporter } from '@/savi/playback/engagement-reporter';

const settings = { ...defaultSettings, saviCloudUrl: location.origin };
const mediaId = 'synthetic';
const long = '例'.repeat(44);
const trackSnapshot = (track, terms) => ({
    track,
    progress: { current: terms.length, total: terms.length, startedAt: Date.now() },
    statusColors: { 0: '#777777', 1: '#cc2233', 2: '#557733', 3: '#448833', 4: '#22aaaa', 5: '#3344cc' },
    stats: {
        dictionary: { tokens: {} },
        sentences: terms.map((text, index) => ({
            text,
            index,
            track,
            start: index * 2000,
            end: index * 2000 + 1500,
            tokenization: {
                tokens: [{ pos: [0, text.length], groupingKey: text, states: [], readings: [], status: 0 }],
            },
        })),
    },
});
const snapshot = {
    mediaId,
    snapshots: [trackSnapshot(1, ['川', '山', '川', long]), trackSnapshot(2, ['空'])],
    settings: { dictionaryTracks: settings.dictionaryTracks },
    anki: { available: false, cardsInfo: {}, dueCards: {} },
};
let listener;
window.playbackRequests = [];
const video = document.querySelector('video');
const binding = {
    video,
    _saviLanguageApplied: 'ja',
    _saviLanguageActive: true,
    _registeredVideoSrc: mediaId,
    _syncedTimestamp: 123,
    _lastSyncedLocation: location.href,
    subscribed: true,
    synced: true,
    uniqueVideoSource: (src) => src === mediaId,
    saviCaptureController: { targetMetadata: () => ({ episodeId: 'qa:river' }) },
    subtitleController: {
        subtitles: [
            { track: 0, start: 500, end: 1400, text: '川のそば' },
            { track: 0, start: 2412, end: 3400, text: '川のそば' },
        ],
    },
    seek: (seconds) => {
        window.playbackRequests.push(seconds);
        seekWithNudge(video, seconds);
    },
};
browser.runtime = {
    sendMessage: async ({ sender, message }) => {
        if (sender !== 'savi-stats' || message.mediaId !== mediaId || message.command !== 'savi-open-saved')
            throw new Error('Unexpected stats message');
        return openSaved(binding, message.point, Date.now() + 8000);
    },
};

// Exercise the production reporter against a real decoder, with manual
// sampling so multiple refreshes cannot hide a second charge for the same time.
const sessions = [];
const reporter = new SaviEngagementReporter({
    enabled: async () => true,
    targetLanguage: async () => 'ja',
    lastInteractionAt: () => performance.now(),
    episodeId: () => 'qa:river',
    send: async (session) => sessions.push(session.engagedMs),
});
const sample = () =>
    reporter.tick({
        playing: !video.paused && !video.ended && video.readyState >= 2,
        visible: true,
        focused: true,
        everPlayed: video.played.length > 0,
        ended: video.ended,
    });
let started;
let timer;
window.startMeasuredPlayback = async () => {
    await reporter.start();
    video.playbackRate = 0.5;
    await video.play();
    started = performance.now();
    sample();
    timer = setInterval(sample, 500);
};
window.stopMeasuredPlayback = () => {
    clearInterval(timer);
    sample();
    const elapsed = performance.now() - started;
    reporter.flush();
    reporter.stop();
    video.pause();
    return { elapsed, sessions };
};
const provider = {
    onRequestStatisticsGeneration: () => () => {},
    onStatisticsSnapshot(fn) {
        listener = fn;
        return () => {
            listener = undefined;
        };
    },
    requestStatisticsSnapshot: () => listener(snapshot),
    requestStatisticsSeek: () => window.playbackRequests.push('seek'),
    requestStatisticsMineSentences: () => window.playbackRequests.push('mine'),
};
window.refreshKnowledge = notifyStudyChange;
i18n.use(initReactI18next)
    .init({ lng: 'en', resources: { en: { translation: english } }, initImmediate: false })
    .then(() =>
        createRoot(document.getElementById('root')).render(
            <ExtensionTheme theme={createTheme(location.search.slice(1))}>
                <Statistics
                    mediaId={mediaId}
                    settings={settings}
                    hasSubtitles
                    dictionaryProvider={provider}
                    onViewAnnotationSettings={() => {}}
                    onOpenOverlay={() => {}}
                    contentPadding={1}
                    sx={{ p: 1 }}
                />
            </ExtensionTheme>
        )
    );
