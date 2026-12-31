import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import Tooltip from '@mui/material/Tooltip';
import SettingsNumberField from './SettingsNumberField';
import SettingsSwitch from './SettingsSwitch';
import SubtitleTrackSelector from './SubtitleTrackSelector';
import { useScreenshotDelayInput } from './useScreenshotDelayInput';

jest.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: { trackNumber: number }) => (options ? `Track ${options.trackNumber}` : key),
    }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
});

async function edit(input: HTMLInputElement, value: string) {
    await act(async () => {
        // Change the DOM value as the browser does, bypassing React's tracking setter.
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

it('keeps the label, bounds and unit and reports numbers for ordinary settings', async () => {
    const save = jest.fn();
    await act(async () =>
        root.render(
            <SettingsNumberField label="Size" min={0.1} max={2} step={0.1} unit="em" value={1} onChange={save} />
        )
    );
    const input = container.querySelector('input')!;
    expect(container.querySelector('label')!.htmlFor).toBe(input.id);
    expect([input.type, input.min, input.max, input.step]).toEqual(['number', '0.1', '2', '0.1']);
    expect(container.textContent).toContain('em');
    await edit(input, '1.5');
    expect(save).toHaveBeenLastCalledWith(1.5);
    await edit(input, '');
    expect(save).toHaveBeenLastCalledWith(0);
});

it('names a number input without repeating its adjacent label on screen', async () => {
    await act(async () =>
        root.render(
            <>
                <span>Seek duration</span>
                <SettingsNumberField aria-label="Seek duration" step={1} value={5} onChange={jest.fn()} />
            </>
        )
    );
    expect(container.querySelector('input')!.getAttribute('aria-label')).toBe('Seek duration');
    expect(container.textContent?.match(/Seek duration/g)).toHaveLength(1);
});

it('keeps incomplete screenshot delays local and restores the saved delay on blur', async () => {
    const save = jest.fn();
    function Delay({ delay }: { delay: number }) {
        const draft = useScreenshotDelayInput(delay, save);
        return <SettingsNumberField label="Delay" step={100} unit="ms" {...draft} />;
    }
    await act(async () => root.render(<Delay delay={200} />));
    const input = container.querySelector('input')!;
    await edit(input, '');
    expect(input.value).toBe('');
    await edit(input, '1.5');
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(input.value).toBe('200');
    await edit(input, '-100');
    expect(save).toHaveBeenCalledWith(-100);
    await act(async () => root.render(<Delay delay={300} />));
    expect(input.value).toBe('300');
});

it('opens the subtitle blur help when hovering over the switch label', async () => {
    const save = jest.fn();
    await act(async () =>
        root.render(
            <ThemeProvider theme={createTheme()}>
                <Tooltip title="Blur subtitles until revealed" enterDelay={0}>
                    <SettingsSwitch label="Subtitle blur" checked={false} onChange={save} />
                </Tooltip>
            </ThemeProvider>
        )
    );
    const label = container.querySelector('label')!;
    // Popper checks for a visible anchor. jsdom has no layout.
    label.getBoundingClientRect = () => new DOMRect(10, 10, 160, 40);
    await act(async () => {
        label.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Blur subtitles until revealed');
    expect(save).not.toHaveBeenCalled();
});

it('links the switch label to its control and honors disabled settings', async () => {
    const save = jest.fn();
    const theme = createTheme();
    const render = (disabled: boolean) =>
        act(async () =>
            root.render(
                <ThemeProvider theme={theme}>
                    <SettingsSwitch label="Capture" checked={false} disabled={disabled} onChange={save} />
                </ThemeProvider>
            )
        );
    await render(true);
    await act(async () => container.querySelector('label')!.click());
    expect(save).not.toHaveBeenCalled();
    await render(false);
    await act(async () => container.querySelector('label')!.click());
    expect(save).toHaveBeenCalledWith(true);
});

it('keeps plain switch labels inline and respects the dialog layout', async () => {
    const save = jest.fn();
    await act(async () =>
        root.render(
            <ThemeProvider theme={createTheme()}>
                <SettingsSwitch
                    variant="plain"
                    label="Remember track choices"
                    checked
                    onChange={save}
                    style={{ marginLeft: 'auto', marginRight: '-13px' }}
                />
            </ThemeProvider>
        )
    );
    const label = container.querySelector('label')!;
    expect(getComputedStyle(label).justifyContent).not.toBe('space-between');
    expect(label.style.marginRight).toBe('-13px');
    expect(label.querySelector('input')!.checked).toBe(true);
    await act(async () => label.click());
    expect(save).toHaveBeenCalledWith(false);
});

it('only offers all tracks in appearance and maps numbered dictionary choices to zero-based indices', async () => {
    const select = jest.fn();
    await act(async () =>
        root.render(<SubtitleTrackSelector allowAll trackCount={3} track="all" onTrackSelected={select} />)
    );
    expect(container.textContent).toContain('settings.allSubtitleTracks');
    expect(container.textContent).toContain('settings.subtitleTrackSelectorHelper');
    await act(async () => root.render(<SubtitleTrackSelector trackCount={2} track={0} onTrackSelected={select} />));
    expect(container.textContent).not.toContain('settings.subtitleTrackSelectorHelper');
    const combo = container.querySelector<HTMLElement>('[role="combobox"]')!;
    // MUI measures the select wrapper when positioning its popup. jsdom has no layout.
    combo.parentElement!.getBoundingClientRect = () => new DOMRect(10, 10, 120, 20);
    await act(async () => {
        combo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options.map((option) => option.textContent)).toEqual(['Track 1', 'Track 2']);
    await act(async () => options[1].click());
    expect(select).toHaveBeenCalledWith(1);
});
