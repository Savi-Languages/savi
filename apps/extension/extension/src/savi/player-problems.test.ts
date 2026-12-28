import { webcrypto } from 'crypto';
import { TextEncoder } from 'util';
import { noteProblem, recentProblems, dismissProblems } from './player-problems';
import { report, copyReport, checkpoint, readCheckpoint } from '@project/common/app/services/player-recovery';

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
    const store: Record<string, number> = { pending: 2, 'soak.problem.update': 1 };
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
    noteProblem('capture');
    noteProblem('capture');
    noteProblem('subtitles');
    expect(await recentProblems()).toEqual(expect.arrayContaining(['capture', 'subtitles']));
    await dismissProblems(['capture']);
    expect(await recentProblems()).toEqual(['subtitles']);
    await dismissProblems(await recentProblems());
    expect(await recentProblems()).toEqual([]);
    expect(store.pending).toBe(2);
});

test('restores only the matching file and ordered subtitles once, without retaining names', async () => {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
    Object.assign(globalThis, { TextEncoder });
    const video = { name: 'private.mp4', size: 10, lastModified: 5 };
    const sub = { name: 'private.srt', size: 42, lastModified: 5 };
    await checkpoint([video, sub], 12500, true);
    expect(JSON.stringify(sessionStorage)).not.toContain('private');
    expect(await readCheckpoint([sub, video])).toBeUndefined();
    expect(await readCheckpoint([{ ...video, lastModified: 6 }, sub])).toBeUndefined();
    expect(await readCheckpoint([video, sub])).toEqual({ ms: 12500, flatten: true });
    expect(await readCheckpoint([video, sub])).toBeUndefined();
});
