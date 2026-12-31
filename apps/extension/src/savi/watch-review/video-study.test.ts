jest.mock('../account', () => ({ storedAccount: jest.fn() }));
jest.mock('./target-service', () => ({
    TargetCloudHttpError: class extends Error {
        constructor(readonly status: number) {
            super('Request failed');
        }
    },
    targetCloud: jest.fn(),
}));
import { targetCloud, TargetCloudHttpError } from './target-service';
import { storedAccount } from '../account';
import { studyControls, type StudyMessage, type VideoStudy } from './video-study';
import { studySubtitle } from './video-study-service';

const cue = {
    lang: 'ja',
    episodeId: 's1',
    episodeTitle: 'Title',
    show: 'Letters',
    lineStartMs: 6000,
    lineEndMs: 7200,
    lineText: '雨が降った',
};
const message: StudyMessage = {
    command: 'savi-study-subtitle',
    item: cue,
    account: 'a',
    focus: '雨',
    meaning: 'rain',
    phrase: false,
    action: 'admit',
    actionId: 'd480b652-2ed6-451b-9d4b-2ada3a782037',
};
const request = jest.fn();
const check = jest.fn();
const submit = (overrides: Partial<StudyMessage> = {}) => studySubtitle('local', { ...message, ...overrides });
const row = { ...cue, id: 'item', focus: '雨', state: 'bookmark', bookmarked: false };
beforeEach(() => {
    jest.resetAllMocks();
    Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: () => message.actionId });
    (storedAccount as jest.Mock).mockResolvedValue({ userId: 'a' });
    (targetCloud as jest.Mock).mockResolvedValue({ user: 'a', request, check });
    request.mockResolvedValueOnce(row).mockResolvedValue({ ...row, state: 'scheduled' });
});

test('only explicit study actions send the selected cue and never a screenshot', async () => {
    expect(await Promise.all([submit(), submit()])).toEqual(['learning', 'learning']);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenNthCalledWith(1, '/v2/watch-review', 'POST', {
        ...cue,
        kind: 'bookmark',
        focus: '雨',
        meaning: 'rain',
        bookmarked: false,
        reason: 'Saved while watching',
    });
    expect(request).toHaveBeenNthCalledWith(2, '/v2/watch-review/item', 'PUT', {
        rating: 'admit',
        actionId: message.actionId,
    });
});

test('sign-out and account changes block admission', async () => {
    expect(await submit({ account: '' })).toEqual('signed-out');
    expect(await submit({ account: 'b' })).toEqual('changed');
    expect(request).not.toHaveBeenCalled();
    check.mockImplementationOnce(async () => {
        (storedAccount as jest.Mock).mockResolvedValue({ userId: 'b' });
        throw Error('changed');
    });
    expect(await submit()).toBe('changed');
    expect(request).toHaveBeenCalledTimes(1);
});

test.each(['admit', 'already_known'] as const)('rechecks the player before committing %s', async (action) => {
    let current = true;
    request
        .mockReset()
        .mockImplementationOnce(async () => {
            current = false;
            return row;
        })
        .mockResolvedValue({ ...row, state: 'scheduled', feedback: 'already_known' });
    const result = await studySubtitle('local', { ...message, action }, async () => current);
    expect(result).toBe('changed');
    expect(request).toHaveBeenCalledTimes(1);
});
test('a denied request does not tell a signed-in learner to sign in', async () => {
    request.mockReset().mockRejectedValueOnce(new TargetCloudHttpError(403));
    expect(await submit()).toBe('denied');
    expect(request).toHaveBeenCalledTimes(1);
});
test('save and known are separate and preserve the review state', async () => {
    request.mockReset().mockResolvedValueOnce({ ...row, bookmarked: true });
    expect(await submit({ action: 'save_bookmark' })).toBe('saved');
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(row).mockResolvedValueOnce({ ...row, feedback: 'already_known' });
    expect(await submit({ action: 'already_known' })).toBe('known');
    expect(request.mock.calls[2][2].rating).toBe('already_known');
});

test('two words or repeated cue times do not share a pending request', async () => {
    request.mockReset().mockImplementation(async (_url, _method, item) => ({ ...item, id: 'saved' }));
    const a = submit({ action: 'save_bookmark' });
    const b = submit({ action: 'save_bookmark', focus: '降った' });
    const c = submit({ action: 'save_bookmark', item: { ...cue, lineStartMs: 4000 } });
    expect(await Promise.all([a, b, c])).toEqual(['saved', 'saved', 'saved']);
    expect(request).toHaveBeenCalledTimes(3);
});

test('an offline retry uses the same action ID and preserves phrase selection', async () => {
    const apply = jest.fn().mockResolvedValueOnce('offline').mockResolvedValueOnce('saved');
    const study: VideoStudy = { cue, apply };
    const node = studyControls(study);
    const field = node.querySelector('textarea')!;
    field.setSelectionRange(0, field.value.length);
    field.dispatchEvent(new Event('select'));
    expect(apply).not.toHaveBeenCalled();
    const save = node.querySelector('button')!;
    expect(save.disabled).toBe(false);
    save.click();
    save.click();
    await Promise.resolve();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(node.textContent).toContain('Reconnect');
    save.click();
    await Promise.resolve();
    expect(apply.mock.calls[0]).toEqual(apply.mock.calls[1]);
    expect(apply.mock.calls[0][0]).toBe(cue.lineText);
    expect(node.textContent).toContain('Saved to Soak');
    expect(save.disabled).toBe(true);
});

test.each([
    [401, 'signed-out'],
    [404, 'unavailable'],
    [409, 'blocked'],
    [503, 'offline'],
] as const)('distinguishes server response %i from a confirmed action', async (status, expected) => {
    request.mockRejectedValueOnce(new TargetCloudHttpError(status));
    expect(await submit()).toBe(expected);
});

test('identifies the same word already known at another cue', async () => {
    request.mockRejectedValueOnce(Object.assign(new TargetCloudHttpError(409), { code: 'watch_already_known' }));
    expect(await submit()).toBe('already-known');
    expect(request).toHaveBeenCalledTimes(2);
});

test('locks the displayed selection until its explicit action settles', async () => {
    let finish!: (value: string) => void;
    const apply = jest
        .fn()
        .mockReturnValueOnce(
            new Promise((resolve) => {
                finish = resolve;
            })
        )
        .mockResolvedValue('saved');
    const section = studyControls({ cue, apply }, { text: '雨', lemma: '雨', meaning: '' });
    const field = section.querySelector('textarea')!;
    const save = section.querySelector('button')!;
    save.click();
    expect(field.disabled).toBe(true);
    expect(save.disabled).toBe(true);
    finish('offline');
    await Promise.resolve();
    expect(field.disabled).toBe(false);
    field.setSelectionRange(2, field.value.length);
    field.dispatchEvent(new Event('select'));
    save.click();
    await Promise.resolve();
    expect(apply.mock.calls.map(([focus]) => focus)).toEqual(['雨', '降った']);
});

test('shows the right confirmations when returning to a word without dictionary data', async () => {
    const apply = jest.fn().mockResolvedValueOnce('saved').mockResolvedValueOnce('known');
    const section = studyControls({ cue, apply }, { text: '雨', lemma: '', meaning: '' });
    const field = section.querySelector('textarea')!;
    const [save, learn, known] = Array.from(section.querySelectorAll('button'));
    save.click();
    await Promise.resolve();
    known.click();
    await Promise.resolve();
    field.setSelectionRange(2, field.value.length);
    field.dispatchEvent(new Event('select'));
    expect(save.disabled).toBe(false);
    expect(section.textContent).not.toContain('Marked known');
    field.setSelectionRange(0, 1);
    field.dispatchEvent(new Event('select'));
    expect(section.textContent).toContain('Marked known');
    expect(section.textContent).toContain('Saved to Soak');
    expect(learn.disabled).toBe(true);
    expect(save.disabled).toBe(true);
    expect(apply).toHaveBeenCalledTimes(2);
});

test('requires the requested state to confirm each action', async () => {
    expect(await submit({ action: 'save_bookmark' })).toBe('unavailable');
    expect(await submit({ action: 'already_known' })).toBe('unavailable');
    request.mockResolvedValueOnce({ ...row, feedback: 'already_known' });
    expect(await submit()).toBe('already-known');
});

test('a later removal survives replay and a fresh save gets a new ID', async () => {
    const fresh = '5a880149-9f92-4546-99a3-251c19adb813';
    const nextId = jest.fn().mockReturnValueOnce(message.actionId).mockReturnValue(fresh);
    Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: nextId });
    const apply = jest
        .fn()
        .mockResolvedValueOnce('offline')
        .mockResolvedValueOnce('superseded')
        .mockResolvedValue('saved');
    const node = studyControls({ cue, apply }, { text: '雨', lemma: '雨', meaning: 'rain' });
    const save = node.querySelector('button')!;
    save.click();
    await Promise.resolve();
    save.click();
    await Promise.resolve();
    expect(node.textContent).toContain('changed in Soak');
    expect(node.textContent).not.toContain('Saved to Soak');
    expect(save.disabled).toBe(false);
    save.click();
    await Promise.resolve();
    expect(apply.mock.calls.map((args) => args[4])).toEqual([message.actionId, message.actionId, fresh]);
    expect(save.disabled).toBe(true);
});

test('a replay of a removed bookmark is not a failed lookup', async () => {
    request.mockReset().mockResolvedValue({ ...row, kind: 'bookmark' });
    expect(await submit({ action: 'save_bookmark' })).toBe('superseded');
    expect(request).toHaveBeenCalledTimes(2);
    request.mockReset().mockResolvedValueOnce(row).mockResolvedValueOnce({ id: 'other', bookmarked: false });
    expect(await submit({ action: 'save_bookmark' })).toBe('unavailable');
});

test.each([
    { phrase: true, meaning: 'rain' },
    { phrase: false, meaning: 'rainfall' },
])('never acknowledges an incompatible pending selection %p', async (selection) => {
    const saved = { ...row, kind: 'bookmark', meaning: 'rain', reason: 'Saved while watching', bookmarked: true };
    request.mockReset().mockResolvedValue(saved);
    const action = 'save_bookmark';
    const same = submit({ action });
    const other = submit({ action, ...selection });
    expect(await Promise.all([same, other])).toEqual(['saved', 'conflict']);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.every((call) => call[1] === 'POST')).toBe(true);
});

test('a missing gloss permits a match but an unrelated gloss cannot be admitted', async () => {
    const item = { ...row, meaning: 'rain', state: 'scheduled' };
    request.mockReset().mockResolvedValue(item);
    expect(await submit({ meaning: '' })).toBe('learning');
    expect(await submit({ meaning: 'a different sense' })).toBe('conflict');
    expect(request.mock.calls.map((args) => args[1])).toEqual(['POST', 'PUT', 'POST']);
});

test('a scheduled cue checks for a newer Known decision on another cue', async () => {
    request.mockReset().mockResolvedValueOnce({ ...row, state: 'scheduled' });
    request.mockRejectedValueOnce(Object.assign(new TargetCloudHttpError(409), { code: 'watch_already_known' }));
    expect(await submit()).toBe('already-known');
    expect(request).toHaveBeenLastCalledWith('/v2/watch-review/item', 'PUT', {
        rating: 'admit',
        actionId: message.actionId,
    });
});

test.each([
    ['save_bookmark', { state: 'scheduled', bookmarked: false }],
    ['admit', { state: 'scheduled', dismissed: true }],
    ['already_known', { state: 'candidate', feedback: null }],
] as const)('a confirmed later change also ends the old %s attempt', async (action, change) => {
    request
        .mockReset()
        .mockResolvedValueOnce(row)
        .mockResolvedValue({ ...row, kind: 'bookmark', ...change });
    expect(await submit({ action })).toBe('superseded');
});

test('a phrase with a missing gloss still matches a previously saved phrase', async () => {
    request.mockReset().mockResolvedValue({ ...row, kind: 'bookmark', reason: 'Saved phrase', bookmarked: true });
    expect(await submit({ action: 'save_bookmark', phrase: true, meaning: '' })).toBe('saved');
    expect(request).toHaveBeenCalledTimes(1);
});

test.each(['admit', 'already_known'] as const)('never applies %s to another selection type', async (action) => {
    const phrase = { ...row, kind: 'bookmark', reason: 'Saved phrase', bookmarked: true };
    request.mockReset().mockResolvedValue(phrase);
    expect(await submit({ action })).toBe('conflict');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]).toBe('POST');
});

test('a superseded decision clears stale progress for only that selection', async () => {
    const apply = jest
        .fn()
        .mockResolvedValueOnce('saved')
        .mockResolvedValueOnce('learning')
        .mockResolvedValueOnce('offline')
        .mockResolvedValueOnce('superseded');
    const node = studyControls({ cue, apply }, { text: '雨', lemma: '雨', meaning: 'rain' });
    const [save, learn, known] = Array.from(node.querySelectorAll('button'));
    for (const button of [save, learn, known, known]) {
        button.click();
        await Promise.resolve();
    }
    expect(node.textContent).toContain('changed in Soak');
    const field = node.querySelector('textarea')!;
    field.setSelectionRange(2, field.value.length);
    field.dispatchEvent(new Event('select'));
    field.setSelectionRange(0, 1);
    field.dispatchEvent(new Event('select'));
    expect(node.textContent).not.toContain('In Soak review.');
    expect(learn.disabled).toBe(false);
    expect(known.disabled).toBe(false);
    expect(save.disabled).toBe(true);
    expect(node.textContent).toContain('Saved to Soak.');
});
