import { createRoot } from 'react-dom/client';
import AnkiUi from '@/ui/components/AnkiUi';
import { defaultSettings } from '@/lib/settings/settings-provider';
import english from '../../public/asbplayer-locales/en.json';
import { clipWriter, clipSession } from '@/savi/capture/clip-notes';
import { capturedSources } from '@/savi/capture/clip-media';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
const callbacks = new Set();
const notes = new Map();
const get = async (k) => notes.get(k);
const write = clipWriter(async () => 'qa', { get, put: async (k, v) => notes.set(k, v) });
const settings = structuredClone(defaultSettings);
settings.tags = ['QA'];
settings.preferMp3 = false;
settings.themeType = window.innerWidth < 600 ? 'light' : 'dark';
const canvas = document.createElement('canvas');
canvas.width = 144;
canvas.height = 68;
const brush = canvas.getContext('2d');
brush.fillStyle = '#008060';
brush.fillRect(0, 0, 144, 68);
brush.fillStyle = '#fff';
brush.font = '16px sans-serif';
brush.fillText('Line one', 12, 39);
const still = canvas.toDataURL('image/jpeg').split(',')[1];
for (const k of ['track1', 'track2', 'track3']) settings.ankiFieldSettings[k].display = true;
const cue = (text, start, end, track) => ({ text, start, end, originalStart: start, originalEnd: end, track });
const subtitle = cue('Line one', 400, 1000, 0);
const initial = {
    type: 'initial',
    open: true,
    canRerecord: true,
    source: 'Synthetic',
    subtitle,
    profiles: [],
    settings,
    inTutorial: false,
    ftueHasSeenAnkiDialogQuickSelect: true,
    word: 'Study',
    definition: 'Synthetic meaning',
    text: 'Both lines',
    surroundingSubtitles: [subtitle, cue('Line two', 1100, 1900, 1)],
    image: { base64: still, extension: 'jpeg' },
    audio: { base64: '', error: 2, extension: 'webm', paddingStart: 0, paddingEnd: 0, start: 0, end: 2000 },
    dialogRequestedTimestamp: 0,
};
const clip = clipSession(
    'qa',
    'synthetic',
    async () => true,
    {
        get,
        keys: async () => Array.from(notes.keys()),
        write,
    },
    capturedSources(initial)
);
window.emit = (message) => callbacks.forEach((fn) => fn(message));
window.openEditor = (noteSession, resume, overrides = {}) =>
    window.emit({
        command: 'updateState',
        state: {
            ...structuredClone(initial),
            noteSession,
            ...(resume ? { ...structuredClone(window.saved), type: 'resume' } : {}),
            ...overrides,
        },
    });
window.savedNotes = () => Array.from(notes.values());
window.received = [];
window.external = [];
window.editorReady = false;
const bridge = {
    addClientMessageListener(fn) {
        callbacks.add(fn);
        return () => callbacks.delete(fn);
    },
    sendMessageFromServer(message) {
        if (message.uiState) window.saved = message.uiState;
    },
    async sendMessageFromServerAndExpectResponse(message) {
        if (message.command === 'http-post') {
            window.external.push(message);
            return { result: [], error: null };
        }
        if (message.command !== 'soak-clip' || message.noteSession !== 'review')
            throw Error('Unexpected bridge request');
        window.received.push(message.operation);
        return { answer: await clip(message.operation) };
    },
    serverIsReady() {
        window.editorReady = true;
    },
};
i18n.use(initReactI18next)
    .init({
        lng: 'en',
        resources: { en: { translation: english } },
        initImmediate: false,
    })
    .then(() => createRoot(document.getElementById('root')).render(<AnkiUi bridge={bridge} />));
