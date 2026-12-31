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
                    onRecover={jest.fn()}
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

test('each recent alert has a recovery action and a separate, retryable dismissal', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const root = createRoot(document.createElement('div'));
    const problems: Problem[] = ['subtitles', 'capture', 'dictionary', 'connection', 'save'];
    const recover = jest.fn().mockResolvedValue('Recording is active.');
    const dismiss = jest.fn().mockRejectedValueOnce(Error('file:///private/track.srt'));
    const click = async (label: string) => {
        const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === label);
        if (!button) throw Error('Missing action ' + label);
        await act(async () => button.click());
    };
    const show = (codes: Problem[]) =>
        act(async () => {
            root.render(
                <PlayerHelp
                    open
                    onClose={jest.fn()}
                    onSettings={jest.fn()}
                    onRecover={recover}
                    dismiss={dismiss}
                    version="1.2.3"
                    problems={codes}
                />
            );
        });
    try {
        await show(problems);
        recover.mockRejectedValueOnce(Error('https://private.invalid/?token=secret'));
        await click('Open track picker');
        expect(document.body.textContent).toMatch(/could not|unavailable/i);
        expect(document.body.textContent).not.toContain('private.invalid');
        await click('Check recording status');
        expect(document.body.textContent).toContain('Recording is active.');
        await click('Open dictionaries');
        await click('Open connection settings');
        await click('Open clip notes');
        expect(recover.mock.calls).toEqual(problems.map((p) => [p]));
        expect(dismiss).not.toHaveBeenCalled();
        expect(document.querySelector('pre')?.textContent).toEqual(report('1.2.3', problems));
        await click('Dismiss subtitles');
        expect(document.body.textContent).toMatch(/could not dismiss/i);
        expect(document.body.textContent).not.toContain('private/track.srt');
        await click('Dismiss all alerts');
        expect(dismiss.mock.calls).toEqual([[['subtitles']], [problems]]);
        let finish!: (msg: string) => void;
        recover.mockImplementationOnce(
            () =>
                new Promise<string>((resolve) => {
                    finish = resolve;
                })
        );
        await click('Check recording status');
        await show(['subtitles']);
        await act(async () => finish('Old recording state'));
        expect(document.body.textContent).not.toContain('Old recording state');
    } finally {
        await act(async () => root.unmount());
    }
});

test('missing track help includes the file picker formats and expired access instructions without an alert', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const root = createRoot(document.createElement('div'));
    try {
        await act(async () =>
            root.render(
                <PlayerHelp
                    open
                    onClose={jest.fn()}
                    onSettings={jest.fn()}
                    onRecover={jest.fn()}
                    dismiss={jest.fn()}
                    version="1.2.3"
                    problems={[]}
                />
            )
        );
        for (const extension of ['.srt', '.ass', '.vtt', '.sup', '.dfxp', '.ttml2']) {
            expect(document.body.textContent?.toLowerCase()).toContain(extension);
        }
        expect(document.body.textContent).toMatch(/reselect/i);
        expect(document.querySelector('pre')?.textContent).toEqual(report('1.2.3', []));
    } finally {
        await act(async () => root.unmount());
    }
});
