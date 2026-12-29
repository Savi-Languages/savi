import { act } from 'react';
import { createRoot } from 'react-dom/client';
import PlayerHelp from './PlayerHelp';
import { report, type Problem } from '../services/player-recovery';

test('copy feedback only applies to the visible report and the latest copy attempt', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const writeText = jest.fn();
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const root = createRoot(document.createElement('div'));
    const noop = () => {};
    const show = (problems: Problem[], open = true) =>
        act(async () => {
            root.render(
                <PlayerHelp
                    open={open}
                    onClose={noop}
                    onSettings={noop}
                    dismiss={noop}
                    version="0.87.0"
                    problems={problems}
                />
            );
        });
    const status = () => document.querySelector('[role="status"]')?.textContent;
    const copy = () =>
        act(async () => {
            const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Copy report');
            expect(button).toBeDefined();
            button!.click();
        });
    try {
        await show(['capture', 'subtitles']);
        let finish!: () => void;
        writeText.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    finish = resolve;
                })
        );
        await copy();
        expect(writeText).toHaveBeenCalledWith(report('0.87.0', ['capture', 'subtitles']));
        await show(['subtitles']);
        await act(async () => {
            finish();
        });
        expect(status()).toBe('');
        writeText.mockRejectedValueOnce(Error('denied'));
        await copy();
        expect(status()).toMatch(/Clipboard unavailable/);
        expect(document.querySelector('pre')?.textContent).toEqual(report('0.87.0', ['subtitles']));
        await show(['subtitles'], false);
        await show(['subtitles']);
        expect(status()).toBe('');
        writeText.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    finish = resolve;
                })
        );
        await copy();
        writeText.mockRejectedValueOnce(Error('denied'));
        await copy();
        await act(async () => {
            finish();
        });
        expect(status()).toMatch(/Clipboard unavailable/);
        writeText.mockResolvedValueOnce(undefined);
        await copy();
        expect(status()).toBe('Report copied.');
    } finally {
        await act(async () => root.unmount());
        if (previous) Object.defineProperty(navigator, 'clipboard', previous);
        else Reflect.deleteProperty(navigator, 'clipboard');
    }
});
