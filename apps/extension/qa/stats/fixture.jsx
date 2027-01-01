import { createRoot } from 'react-dom/client';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import english from '../../public/asbplayer-locales/en.json';
import { defaultSettings } from '@/lib/settings/settings-provider';
import { createTheme } from '@/lib/theme';
import Statistics from '@/ui/components/Statistics';
import ExtensionTheme from '@/ui/components/ExtensionTheme';
import { notifyStudyChange } from '@/savi/watch-review/study-changes';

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
