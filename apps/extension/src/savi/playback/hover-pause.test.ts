import { SaviHoverPause } from './hover-pause';

describe('hover holds the current subtitle after its playback tail', () => {
    let video: HTMLVideoElement;
    let paused: boolean;
    let enabled: boolean;
    let onPopup: boolean;
    let resumeOnLeave: boolean;
    let panelOpen: boolean;
    let pause: jest.Mock;
    let play: jest.Mock;
    let controller: SaviHoverPause;
    let line: HTMLElement;
    let cues: (typeof cue)[];
    const cue = { text: '私は君を利用している', start: 1000, end: 4000, track: 0 };
    const move = (target: Element) => target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    const advance = (seconds: number) => {
        video.currentTime = seconds;
        jest.advanceTimersByTime(100);
    };

    beforeEach(() => {
        jest.useFakeTimers();
        document.body.innerHTML =
            '<div class="asbplayer-subtitles"><span data-track="0">私は君を<ruby>利用<rt>りよう</rt></ruby>している</span></div>';
        line = document.querySelector('[data-track]')!;
        video = document.createElement('video');
        paused = false;
        enabled = true;
        onPopup = false;
        resumeOnLeave = true;
        panelOpen = false;
        cues = [cue];
        video.currentTime = 2;
        Object.defineProperty(video, 'paused', { get: () => paused });
        pause = jest.fn(() => {
            paused = true;
            video.dispatchEvent(new Event('pause'));
        });
        play = jest.fn(() => {
            paused = false;
            video.dispatchEvent(new Event('play'));
        });
        controller = new SaviHoverPause({
            video,
            subtitles: () => cues,
            enabled: () => enabled,
            pause,
            play,
            overPopup: () => onPopup,
            resumeOnLeave: () => resumeOnLeave,
            holdOpen: () => panelOpen,
        });
        controller.start();
    });
    afterEach(() => {
        controller.stop();
        jest.useRealTimers();
        document.body.innerHTML = '';
    });

    test.each([4000, 4090])('hover stops at the following Japanese cue at %i ms', (start) => {
        cues.push({ ...cue, start: 3990, end: 6000, track: 1 });
        cues.push({ ...cue, text: '次の行', start, end: 5000 });
        move(line);
        advance((start - 1) / 1000);
        expect(pause).not.toHaveBeenCalled();
        advance(start / 1000);
        expect(pause).toHaveBeenCalledTimes(1);
        move(document.body);
        expect(play).toHaveBeenCalledTimes(1);
    });

    test('Japanese hover plays to the end, holds without further mouse movement, and resumes on leave', () => {
        move(line.querySelector('ruby')!);
        expect(pause).not.toHaveBeenCalled();
        advance(4);
        expect(pause).not.toHaveBeenCalled();
        advance(4.199);
        expect(pause).not.toHaveBeenCalled();
        advance(4.2);
        expect(pause).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(1000);
        expect(play).not.toHaveBeenCalled();
        move(document.body);
        expect(play).toHaveBeenCalledTimes(1);
    });
    test('leaving before the end cancels the pending pause', () => {
        move(line);
        move(document.body);
        advance(4.4);
        expect(pause).not.toHaveBeenCalled();
    });
    test('the definition popup keeps the original cue armed and held', () => {
        move(line);
        onPopup = true;
        move(document.body);
        advance(4.2);
        expect(pause).toHaveBeenCalledTimes(1);
        move(document.body);
        expect(play).not.toHaveBeenCalled();
        onPopup = false;
        move(document.body);
        expect(play).toHaveBeenCalledTimes(1);
    });
    test('fast playback crossing the boundary still pauses', () => {
        video.playbackRate = 2;
        move(line);
        advance(4.28);
        expect(pause).toHaveBeenCalledTimes(1);
    });
    test('does not resume an existing manual pause', () => {
        paused = true;
        move(line);
        advance(4);
        move(document.body);
        expect(pause).not.toHaveBeenCalled();
        expect(play).not.toHaveBeenCalled();
    });
    test('seeking cancels the old cue and pause ownership', () => {
        move(line);
        advance(4.2);
        video.dispatchEvent(new Event('seeking'));
        move(document.body);
        expect(play).not.toHaveBeenCalled();
    });
    test('manual play after a held pause overrides the hover', () => {
        move(line);
        advance(4.2);
        paused = false;
        video.dispatchEvent(new Event('play'));
        advance(4.2);
        expect(pause).toHaveBeenCalledTimes(1);
    });
    test('disabled hover and notification text never arm a pause', () => {
        enabled = false;
        move(line);
        advance(4.2);
        expect(pause).not.toHaveBeenCalled();
        enabled = true;
        video.currentTime = 2;
        line.textContent = 'Loaded subtitles';
        move(line);
        advance(4);
        expect(pause).not.toHaveBeenCalled();
    });
    test('leaving during the Netflix pause acknowledgement resumes when it arrives', () => {
        pause.mockImplementation(() => {});
        move(line);
        advance(4.2);
        move(document.body);
        expect(play).not.toHaveBeenCalled();
        paused = true;
        video.dispatchEvent(new Event('pause'));
        expect(play).toHaveBeenCalledTimes(1);
    });
    test('buffering does not pause based on wall time', () => {
        move(line);
        jest.advanceTimersByTime(5000);
        expect(pause).not.toHaveBeenCalled();
        advance(4.2);
        expect(pause).toHaveBeenCalledTimes(1);
    });
    test('overlapping tracks use the hovered track end', () => {
        cues = [{ ...cue, end: 2500, track: 1 }, cue];
        move(line);
        advance(2.6);
        expect(pause).not.toHaveBeenCalled();
        advance(4.2);
        expect(pause).toHaveBeenCalledTimes(1);
    });
    test('replacing or retiming subtitles cancels the old deadline', () => {
        move(line);
        cues = [{ ...cue, end: 6000 }];
        advance(4.2);
        expect(pause).not.toHaveBeenCalled();
        move(line);
        advance(6.2);
        expect(pause).toHaveBeenCalledTimes(1);
    });
    test('a manual pause before the deadline is never auto-resumed', () => {
        move(line);
        paused = true;
        video.dispatchEvent(new Event('pause'));
        advance(4.2);
        move(document.body);
        expect(pause).not.toHaveBeenCalled();
        expect(play).not.toHaveBeenCalled();
    });
    test('teardown removes a pending deadline', () => {
        move(line);
        controller.stop();
        advance(4.2);
        expect(pause).not.toHaveBeenCalled();
    });
    test('pause-only preference never resumes on leave', () => {
        resumeOnLeave = false;
        move(line);
        advance(4.2);
        move(document.body);
        expect(pause).toHaveBeenCalledTimes(1);
        expect(play).not.toHaveBeenCalled();
    });
    test('can arm from a visible cue in its tail', () => {
        advance(4.1);
        expect(controller.handlesHover(line)).toBe(true);
        move(line);
        expect(pause).not.toHaveBeenCalled();
        advance(4.2);
        expect(pause).toHaveBeenCalledTimes(1);
    });
    test('clamps the tail to the media duration', () => {
        Object.defineProperty(video, 'duration', { value: 4.1 });
        move(line);
        advance(4.099);
        expect(pause).not.toHaveBeenCalled();
        advance(4.1);
        expect(pause).toHaveBeenCalledTimes(1);
    });
    test('only claims hover events it can actually match', () => {
        expect(controller.handlesHover(line)).toBe(true);
        video.currentTime = 4.5; // a held subtitle after its cue deadline
        expect(controller.handlesHover(line)).toBe(false); // caller uses immediate pause
        video.currentTime = 2;
        line.textContent = 'different rendered text';
        expect(controller.handlesHover(line)).toBe(false);
    });
    test('leaving the window does not resume behind an open study panel', () => {
        move(line);
        advance(4.2);
        panelOpen = true;
        document.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: null }));
        jest.advanceTimersByTime(100);
        expect(play).not.toHaveBeenCalled();
        panelOpen = false;
        jest.advanceTimersByTime(100);
        expect(play).toHaveBeenCalledTimes(1);
    });
    test('cue HTML is parsed in an inert document', () => {
        const create = jest.spyOn(document, 'createElement');
        cues = [{ ...cue, text: '<img src="https://untrusted.invalid/" onerror="alert(1)">私は君を利用している' }];
        move(line);
        advance(4.2);
        expect(create).toHaveBeenCalledWith('template');
        const template = create.mock.results.find((r) => r.value instanceof HTMLTemplateElement)?.value;
        expect(template.content.ownerDocument).not.toBe(document);
        expect(template.content.querySelector('img')).not.toBeNull();
        expect(document.querySelector('img')).toBeNull();
        expect(pause).toHaveBeenCalledTimes(1);
        create.mockRestore();
    });
    test('returning to the held line cancels the panel release poll', () => {
        move(line);
        advance(4.2);
        panelOpen = true;
        document.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: null }));
        jest.advanceTimersByTime(100);
        video.currentTime = 4.22; // a late platform pause acknowledgement
        move(line);
        panelOpen = false;
        jest.advanceTimersByTime(100);
        expect(play).not.toHaveBeenCalled();
        move(document.body);
        expect(play).toHaveBeenCalledTimes(1);
    });
    test('a dropped platform pause cannot own a later manual pause forever', () => {
        pause.mockImplementation(() => {});
        move(line);
        advance(4.2);
        move(document.body);
        jest.advanceTimersByTime(2100);
        paused = true;
        video.dispatchEvent(new Event('pause'));
        expect(play).not.toHaveBeenCalled();
        expect(controller.hasOwnedPause).toBe(false);
    });
});
