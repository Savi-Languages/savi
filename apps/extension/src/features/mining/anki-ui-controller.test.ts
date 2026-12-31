import type { AnkiUiSavedState, ShowAnkiUiMessage } from '@/lib';
import type Binding from '@/services/binding';
import AnkiUiController from './anki-ui-controller';
import { clipWriter, type Command, type Stored } from '@/savi/capture/clip-notes';

let mockOwner: string | undefined;
let mockReceive: (message: unknown) => Promise<void>;
const mockClient = {
    updateState: jest.fn(),
    sendMessage: jest.fn(),
    onMessage: (fn: typeof mockReceive) => {
        mockReceive = fn;
    },
};
const mockFrame = {
    bound: false,
    hidden: true,
    bind: async () => {
        const fresh = !mockFrame.bound;
        mockFrame.bound = true;
        return fresh;
    },
    client: async () => mockClient,
    show: () => {
        mockFrame.hidden = false;
    },
    hide: () => {
        mockFrame.hidden = true;
    },
    unbind: () => {
        mockFrame.bound = false;
        mockFrame.hidden = true;
    },
};
jest.mock('@/services/binding', () => ({ __esModule: true, default: class {} }));
jest.mock('@/savi/account', () => ({ storedAccount: async () => (mockOwner ? { userId: mockOwner } : undefined) }));
jest.mock('@/services/ui-frame', () => ({ uiFrameForPage: () => mockFrame }));
jest.mock('@/services/extension-global-state-provider', () => ({
    ExtensionGlobalStateProvider: class {
        async getAll() {
            return {};
        }
    },
}));
jest.mock('@/services/tutorial', () => ({ isOnTutorialPage: () => false }));
jest.mock('@/lib', () => ({ PostMinePlayback: { pause: 'pause' } }));
jest.mock('@/lib/util', () => ({ sourceString: () => 'Synthetic source' }));

const cue = { start: 100, end: 700, track: 0, text: 'A synthetic cue' };
const message = { subtitle: cue, surroundingSubtitles: [cue] } as unknown as ShowAnkiUiMessage;
const editor = { subtitle: cue, text: 'A private change', dialogRequestedTimestamp: 0 } as unknown as AnkiUiSavedState;
let controller: AnkiUiController;
let binding: Binding;
beforeEach(() => {
    mockOwner = 'alice';
    document.title = 'Sample A';
    jest.clearAllMocks();
    controller = new AnkiUiController();
    binding = {
        registeredVideoSrc: 'local-video',
        pause: jest.fn(),
        seek: jest.fn(),
        keyBindings: { bind: jest.fn(), unbind: jest.fn() },
        subtitleController: { notification: jest.fn() },
        mobileVideoOverlayController: {},
        video: { currentTime: 0 },
        subtitleFileName: () => 'sample.srt',
        url: () => 'https://example.test/sample',
        settings: {
            getSingle: async () => 'en',
            profiles: async () => [],
            activeProfile: async () => undefined,
        },
        rerecord: jest.fn(),
    } as unknown as Binding;
    controller.updateSettings({} as never, binding.settings);
});
afterEach(() => controller.unbind());
const state = () => mockClient.updateState.mock.calls.at(-1)![0];

it('does not offer local notes to a signed-out editor or an unscoped legacy resume', async () => {
    mockOwner = undefined;
    await controller.show(binding, message);
    expect(state().noteSession).toBeUndefined();
    mockOwner = 'alice';
    await controller.showAfterRetakingScreenshot(binding, editor);
    expect(state().type).toBe('resume');
    expect(state().noteSession).toBeUndefined();
});

it('retains the current clip through a screenshot, rotates the ticket scope and rejects the old editor', async () => {
    await controller.show(binding, message);
    const initial = state().noteSession;
    expect(initial).toBeTruthy();
    await mockReceive({ command: 'rewind', uiState: editor });
    expect(controller.showing).toBe(false);
    expect(await controller.canRetake(binding, binding.ankiUiSavedState!)).toBe(true);
    await controller.showAfterRetakingScreenshot(binding, structuredCopy(binding.ankiUiSavedState!));
    expect(state().text).toBe(editor.text);
    expect(state().noteSession).toBeTruthy();
    expect(state().noteSession).not.toBe(initial);
    await mockReceive({
        command: 'soak-clip',
        messageId: 'stale',
        noteSession: initial,
        operation: { op: 'write', ticket: 'old' },
    });
    expect(mockClient.sendMessage).toHaveBeenCalledWith({ messageId: 'stale', answer: false });
});

function structuredCopy(value: AnkiUiSavedState) {
    return JSON.parse(JSON.stringify(value)) as AnkiUiSavedState;
}

it.each(['account', 'signed out', 'episode', 'media', 'unbind'])(
    'does not reopen a previous draft after a change of %s',
    async (change) => {
        await controller.show(binding, message);
        await mockReceive({ command: 'rewind', uiState: editor });
        const saved = structuredCopy(binding.ankiUiSavedState!);
        if (change === 'account') mockOwner = 'bob';
        if (change === 'signed out') mockOwner = undefined;
        if (change === 'episode') document.title = 'Sample B';
        if (change === 'media') Object.assign(binding, { registeredVideoSrc: 'another-file' });
        if (change === 'unbind') controller.unbind();
        expect(await controller.canRetake(binding, saved)).toBe(false);
        await controller.showAfterRetakingScreenshot(binding, saved);
        expect(mockClient.updateState).toHaveBeenCalledTimes(1);
        expect(controller.showing).toBe(false);
    }
);

it('recovers the edited draft from an interrupted retake on a paused video without a second pause', async () => {
    Object.assign(binding.video, { paused: true });
    await controller.show(binding, message);
    const first = state().noteSession;
    (binding.rerecord as jest.Mock).mockResolvedValue(false);
    await mockReceive({ command: 'rerecord', uiState: editor, recordStart: 100, recordEnd: 700 });
    expect(controller.showing).toBe(true);
    expect(binding.pause).toHaveBeenCalledTimes(1);
    expect(state().type).toBe('resume');
    expect(state().text).toBe(editor.text);
    expect(state().noteSession).not.toBe(first);
});

it.each(['playing', 'seeking', 'another recording', 'playing during setup'])(
    'keeps a cancelled retake in the current editor state without interrupting %s',
    async (action) => {
        await controller.show(binding, message);
        Object.assign(binding.video, { paused: action !== 'playing', seeking: action === 'seeking' });
        Object.assign(binding, { recordingMedia: action === 'another recording' });
        if (action === 'playing during setup') {
            Object.assign(binding.settings, {
                profiles: async () => {
                    Object.assign(binding.video, { paused: false });
                    return [];
                },
            });
        }
        (binding.rerecord as jest.Mock).mockResolvedValue(false);
        await mockReceive({ command: 'rerecord', uiState: editor, recordStart: 100, recordEnd: 700 });
        expect(controller.showing).toBe(false);
        expect(binding.pause).toHaveBeenCalledTimes(1);
        expect(binding.ankiUiSavedState?.text).toBe(editor.text);
        expect(await controller.canRetake(binding, binding.ankiUiSavedState!)).toBe(true);
        mockOwner = 'bob';
        expect(await controller.canRetake(binding, binding.ankiUiSavedState!)).toBe(false);
    }
);

it.each(['account', 'media', 'unbind', 'another editor'])(
    'does not recover an interrupted draft after a change of %s',
    async (change) => {
        await controller.show(binding, message);
        Object.assign(binding.video, { paused: true });
        (binding.rerecord as jest.Mock).mockImplementation(async () => {
            if (change === 'account') mockOwner = 'bob';
            if (change === 'media') Object.assign(binding, { registeredVideoSrc: 'next-file' });
            if (change === 'unbind') controller.unbind();
            if (change === 'another editor') await controller.show(binding, message);
            return false;
        });
        await mockReceive({ command: 'rerecord', uiState: editor, recordStart: 100, recordEnd: 700 });
        expect(binding.ankiUiSavedState).toBeUndefined();
        expect(controller.showing).toBe(change === 'another editor');
        expect(state().type).toBe('initial');
        expect(binding.pause).toHaveBeenCalledTimes(change === 'another editor' ? 2 : 1);
    }
);

it('does not expose an old draft if the account changes while rerecording', async () => {
    await controller.show(binding, message);
    await mockReceive({ command: 'rerecord', uiState: editor, recordStart: 100, recordEnd: 700 });
    const saved = structuredCopy((binding.rerecord as jest.Mock).mock.calls[0][2]);
    mockOwner = 'bob';
    await controller.showAfterRerecord(binding, saved);
    expect(mockClient.updateState).toHaveBeenCalledTimes(1);
    expect(controller.showing).toBe(false);
});

it('discards an opening request if the video is removed during setup', async () => {
    const pending = controller.show(binding, message);
    controller.unbind();
    await pending;
    expect(controller.showing).toBe(false);
    expect(mockClient.updateState).not.toHaveBeenCalled();
});

it('retains the owner on a successful rerecord and rejects its late duplicate response', async () => {
    await controller.show(binding, message);
    const original = state().noteSession;
    await mockReceive({ command: 'rerecord', uiState: editor, recordStart: 100, recordEnd: 700 });
    const saved = structuredCopy((binding.rerecord as jest.Mock).mock.calls[0][2]);
    expect(JSON.stringify(saved)).not.toContain('alice');
    await controller.showAfterRerecord(binding, saved);
    expect(state().noteSession).toBeTruthy();
    expect(state().noteSession).not.toBe(original);
    expect(state().text).toBe(editor.text);
    await controller.showAfterRerecord(binding, saved);
    expect(mockClient.updateState).toHaveBeenCalledTimes(2);
});

it('rechecks the account after the editor has finished loading', async () => {
    Object.assign(binding.settings, {
        profiles: async () => {
            mockOwner = 'bob';
            return [];
        },
    });
    await controller.show(binding, message);
    expect(controller.showing).toBe(false);
    expect(mockClient.updateState).not.toHaveBeenCalled();
    expect(binding.subtitleController.notification).toHaveBeenCalled();
});

it.each(['bob', undefined])(
    'closes a visible clip on account change to %s and forgets the old editor',
    async (next) => {
        const previous = Object.getOwnPropertyDescriptor(globalThis, 'browser');
        let changed: (changes: Record<string, unknown>, area: string) => void = () => {};
        const onChanged = {
            addListener: jest.fn((fn: typeof changed) => {
                changed = fn;
            }),
            removeListener: jest.fn(),
        };
        Object.defineProperty(globalThis, 'browser', { configurable: true, value: { storage: { onChanged } } });
        try {
            await controller.show(binding, message);
            expect(controller.showing).toBe(true);
            changed({ saviAccount: { newValue: { userId: 'alice' } } }, 'local');
            changed({ saviAccount: { newValue: { userId: 'bob' } } }, 'sync');
            changed({ other: {} }, 'local');
            expect(controller.showing).toBe(true);
            const oldMessage = mockReceive;
            const noteSession = state().noteSession;
            mockOwner = next;
            changed({ saviAccount: { newValue: next ? { userId: next } : undefined } }, 'local');
            expect(controller.showing).toBe(false);
            expect(binding.subtitleController.forceHideSubtitles).toBe(false);
            expect(binding.mobileVideoOverlayController.forceHide).toBe(false);
            expect(binding.keyBindings.bind).toHaveBeenCalledWith(binding);
            expect(onChanged.removeListener).toHaveBeenCalledWith(changed);
            mockOwner = 'alice';
            await oldMessage({ command: 'soak-clip', noteSession, messageId: 'late', operation: { op: 'preview' } });
            expect(mockClient.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ messageId: 'late' }));
        } finally {
            controller.unbind();
            if (previous) Object.defineProperty(globalThis, 'browser', previous);
            else Reflect.deleteProperty(globalThis, 'browser');
        }
    }
);

it.each([false, true])(
    'routes a reviewed cue only for the current editor, video and account (image %s)',
    async (attach) => {
        const previous = Object.getOwnPropertyDescriptor(globalThis, 'browser');
        const rows = new Map<string, Stored>();
        const write = clipWriter(async () => mockOwner, {
            get: async (key) => rows.get(key),
            put: async (key, value) => {
                rows.set(key, value);
            },
        });
        const sendMessage = jest.fn(async ({ message }: { message: { change: Parameters<typeof write>[0] } }) => {
            await write(message.change);
            return { ok: true };
        });
        const local = { get: async (key: string) => ({ [key]: rows.get(key) }) };
        Object.defineProperty(globalThis, 'browser', {
            configurable: true,
            value: { storage: { local }, runtime: { sendMessage } },
        });
        try {
            const base64 = btoa('\xff\xd8\xffsynthetic');
            await controller.show(binding, attach ? { ...message, image: { base64, extension: 'jpeg' } } : message);
            const noteSession = state().noteSession;
            async function send(operation: Command) {
                await mockReceive({ command: 'soak-clip', noteSession, messageId: 'clip', operation });
                return mockClient.sendMessage.mock.calls.at(-1)![0].answer;
            }
            const preview: Command = {
                op: 'preview',
                attachments: attach ? ['image'] : undefined,
                note: {
                    ...cue,
                    collection: 'QA',
                    format: 'Sentence',
                    word: '',
                    definition: 'Example',
                    tracks: ['A synthetic cue'],
                    tags: [],
                    fields: { Front: cue.text, Back: 'Example' },
                },
            };
            const cancelled = await send(preview);
            expect(await send({ op: 'discard' })).toBe(true);
            expect(await send({ op: 'write', ticket: cancelled.ticket, asNew: false })).toBe(false);
            const first = await send(preview);
            expect(first).toMatchObject({ duplicate: false });
            expect(JSON.stringify(first)).not.toContain(base64);
            expect(sendMessage).not.toHaveBeenCalled();
            expect(await send({ op: 'write', ticket: first.ticket, asNew: false })).toBe(true);
            expect(rows.size).toBe(1);
            expect([...rows.values()][0].note.media).toEqual(
                attach ? [{ slot: 'image', mime: 'image/jpeg', base64 }] : undefined
            );
            const second = await send(preview);
            expect(second).toMatchObject({ duplicate: true });
            expect(JSON.stringify(second)).not.toContain(base64);
            if (attach) expect(second.matches[0].attachments).toEqual(['image']);
            else expect(second.changes).toEqual([]);
            const copy: Command = { op: 'write', ticket: second.ticket, asNew: true };
            mockOwner = 'bob';
            expect(await send(copy)).toBe(false);
            mockOwner = 'alice';
            document.title = 'Sample B';
            expect(await send(copy)).toBe(false);
            document.title = 'Sample A';
            await mockReceive({ command: 'rewind', uiState: editor });
            expect(await send(copy)).toBe(false);
            expect(sendMessage).toHaveBeenCalledTimes(1);
            expect(rows.size).toBe(1);
        } finally {
            if (previous) Object.defineProperty(globalThis, 'browser', previous);
            else Reflect.deleteProperty(globalThis, 'browser');
        }
    }
);
