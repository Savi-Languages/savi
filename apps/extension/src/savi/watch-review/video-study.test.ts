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
