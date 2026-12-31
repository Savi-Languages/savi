import { noteProblem, recentProblems, dismissProblems } from './player-problems';
import { report, copyReport } from '@/player/services/player-recovery';

test('copies a preview with no arbitrary error fields and handles denial', async () => {
    const text = report('0.87.0', ['save', 'subtitles', 'save', 'file:///private/path' as any]);
    expect(JSON.parse(text)).toEqual({ version: '0.87.0', categories: ['subtitles', 'save'] });
    expect(report('token=hidden', [])).not.toContain('hidden');
    const writeText = jest.fn().mockRejectedValueOnce(Error('denied')).mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    expect(await copyReport('0.87.0', ['save'])).toBe(false);
    expect(await copyReport('0.87.0', ['save'])).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith(report('0.87.0', ['save']));
});

test('reopens the latest category and dismisses only alerts, leaving pending work intact', async () => {
    const store: Record<string, number> = {
        pending: 2,
        'soak.clip.example': 11,
        'soak.problem.update': 1,
        'soak.problem.save': Date.now() - 7 * 86400000,
        'soak.problem.dictionary': Date.now() + 86400000,
    };
    Object.assign(globalThis, {
        browser: {
            storage: {
                local: {
                    set: async (data: Record<string, number>) => Object.assign(store, data),
                    get: async () => store,
                    remove: async (keys: string[]) => keys.forEach((k) => delete store[k]),
                },
            },
        },
    });
    expect(await recentProblems()).toEqual([]);
    const now = Date.now() - 1000;
    const clock = jest.spyOn(Date, 'now');
    try {
        const history = ['capture', 'subtitles', 'dictionary', 'save', 'connection', 'subtitles'] as const;
        history.forEach((code, i) => {
            clock.mockReturnValue(now + i);
            noteProblem(code);
        });
        expect(await recentProblems()).toEqual(['subtitles', 'connection', 'save', 'dictionary', 'capture']);
    } finally {
        clock.mockRestore();
    }
    await dismissProblems(['capture']);
    expect(await recentProblems()).toEqual(['subtitles', 'connection', 'save', 'dictionary']);
    await dismissProblems(await recentProblems());
    expect(await recentProblems()).toEqual([]);
    expect(store).toEqual({ pending: 2, 'soak.clip.example': 11, 'soak.problem.update': 1 });
});

test('drops unrecognized runtime categories before storage or dismissal', async () => {
    const local = { set: jest.fn().mockResolvedValue(undefined), remove: jest.fn().mockResolvedValue(undefined) };
    Object.assign(globalThis, { browser: { storage: { local } } });
    noteProblem('private-file.srt' as any);
    noteProblem('connection');
    await dismissProblems(['private-file.srt' as any, 'save', 'save']);
    expect(local.set).toHaveBeenCalledTimes(1);
    expect(local.set).toHaveBeenCalledWith({ 'soak.problem.connection': expect.any(Number) });
    expect(local.remove).toHaveBeenCalledWith(['soak.problem.save']);
});

test('only primitive version strings can appear in the report', () => {
    const malformed = { toString: () => '0.87.0', file: 'private.mp4' };
    expect(JSON.parse(report(malformed as any, ['connection']))).toEqual({
        version: 'unavailable',
        categories: ['connection'],
    });
});
