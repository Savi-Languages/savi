/** @jest-environment-options {"url":"https://open.spotify.com/"} */
import { autoFixture, settle, sent, send, id } from './spotify-panel.testFixtures';
import { SpotifyPanel } from './spotify-panel';

it('automatically records verified playback once, pauses segments, and respects Stop until the next item', async () => {
    const f = await autoFixture();
    await f.advance();
    expect(sent.some((m) => m.command === 'savi-start-capture')).toBe(false);
    expect(f.p.isCapturing()).toBe(false);
    f.play();
    await f.advance(12);
    expect(sent.filter((m) => m.command === 'savi-start-capture')).toEqual([
        expect.objectContaining({ manuallyRequested: false }),
    ]);
    // What the background's ownership ping reads: a paused capture is still
    // owned, a stopped one is not.
    expect(f.p.isCapturing()).toBe(true);
    Object.defineProperty(f.media, 'paused', { value: true, writable: true });
    jest.advanceTimersByTime(250);
    await settle();
    expect(sent.filter((m) => m.command === 'savi-playback-state').at(-1)?.ops).toContainEqual({ op: 'segment-end' });
    expect(f.p.isCapturing()).toBe(true);
    f.play();
    await f.advance(12);
    expect(sent.filter((m) => m.command === 'savi-start-capture')).toHaveLength(1);
    Array.from(f.root.querySelectorAll('button'))
        .find((b) => b.textContent === 'Stop and save audio')!
        .click();
    await f.advance(12);
    expect(sent.filter((m) => m.command === 'savi-start-capture')).toHaveLength(1);
    expect(f.p.isCapturing()).toBe(false);
    document.querySelector('a')!.href = '/episode/abcdefghijklmnopqrstuv';
    await f.advance(1);
    f.importLines();
    await f.advance(12);
    expect(sent.filter((m) => m.command === 'savi-start-capture')).toHaveLength(2);
    f.p.stop();
});
it.each([{ autoCapture: false }, { muted: true }, { untimed: true }])(
    'does not auto-record when blocked by %j',
    async (options) => {
        const f = await autoFixture(options);
        f.play();
        await f.advance(12);
        expect(sent.some((m) => m.command === 'savi-start-capture')).toBe(false);
        f.p.stop();
    }
);
it('backs off failed automatic starts instead of requesting capture every tick', async () => {
    const f = await autoFixture({ fail: true });
    f.play();
    await f.advance(40);
    expect(sent.filter((m) => m.command === 'savi-start-capture')).toHaveLength(1);
    await f.advance(100);
    expect(sent.filter((m) => m.command === 'savi-start-capture')).toHaveLength(2);
    f.p.stop();
});
it('does not open an audio segment if playback pauses while capture startup is pending', async () => {
    const f = await autoFixture();
    let resolveStart!: (value: any) => void;
    const originalSend = (f.p as any).deps.send;
    (f.p as any).deps.send = (message: any) => {
        if (message.command === 'savi-start-capture') {
            sent.push(message);
            return new Promise((resolve) => {
                resolveStart = resolve;
            });
        }
        return originalSend(message);
    };
    f.play();
    await f.advance(12);
    expect(sent.filter((m) => m.command === 'savi-start-capture')).toHaveLength(1);
    Object.defineProperty(f.media, 'paused', { value: true, writable: true });
    jest.advanceTimersByTime(250);
    await settle();
    resolveStart({ started: true, audio: { state: 'recording' } });
    await settle();
    await (f.p as any).captureChain;
    expect(sent.filter((m) => m.command === 'savi-playback-state').flatMap((m) => m.ops)).not.toContainEqual(
        expect.objectContaining({ op: 'segment-start' })
    );
    f.p.stop();
});
it.each([false, true])('stops a delayed manual start after a mute, slow local read %s', async (slowRead) => {
    const options = { muted: false, autoCapture: false };
    const f = await autoFixture(options);
    let resolveStart!: (value: any) => void;
    const originalSend = (f.p as any).deps.send;
    (f.p as any).deps.send = (message: any) => {
        if (message.command !== 'savi-start-capture') return originalSend(message);
        sent.push(message);
        return new Promise((resolve) => {
            resolveStart = resolve;
        });
    };
    try {
        f.play();
        await f.advance(12);
        Array.from(f.root.querySelectorAll('button'))
            .find((b) => b.textContent === 'Record audio')!
            .click();
        expect(sent.find((m) => m.command === 'savi-start-capture')?.manuallyRequested).toBe(true);
        if (slowRead) {
            const settings = (f.p as any).deps.settings;
            (f.p as any).deps.settings = () => new Promise(() => {});
            f.p.onSettingsChanged({ saviMutedSites: { newValue: ['open.spotify.com'] } }, 'local');
            (f.p as any).deps.settings = settings;
        } else {
            options.muted = true;
            f.p.onSettingsChanged({ saviMutedSites: {} }, 'local');
            await f.advance(2);
            expect((f.root.host as HTMLElement).hidden).toBe(true);
            options.muted = false;
            f.p.onSettingsChanged({ saviMutedSites: {} }, 'local');
            await f.advance(2);
        }
        resolveStart({ started: true, generation: 'old', audio: { state: 'recording' } });
        await f.advance(2);
        expect(f.p.isCapturing()).toBe(false);
        if (slowRead) {
            f.p.onSettingsChanged({ saviRoamingSettings: {} }, 'local');
            await f.advance(2);
            expect((f.root.host as HTMLElement).hidden).toBe(true);
            f.p.onSettingsChanged({ saviMutedSites: { newValue: [] } }, 'local');
            await f.advance(2);
            expect((f.root.host as HTMLElement).hidden).toBe(false);
        }
        expect(sent.filter((m) => m.command === 'savi-stop-capture')).toEqual([
            expect.objectContaining({ generation: 'old' }),
        ]);
        expect(sent.filter((m) => m.command === 'savi-playback-state').flatMap((m) => m.ops)).not.toContainEqual(
            expect.objectContaining({ op: 'segment-start' })
        );
    } finally {
        f.p.stop();
    }
});

it('honors site mute before a slow background reply and ignores a later stale error', async () => {
    const options = { muted: false };
    const f = await autoFixture(options);
    f.play();
    await f.advance(12);
    expect(f.p.isCapturing()).toBe(true);
    const originalSend = (f.p as any).deps.send;
    let reject!: (e: Error) => void;
    (f.p as any).deps.send = (message: any) => {
        if (message.command !== 'savi-watch-interest-config') return originalSend(message);
        return new Promise((_, fail) => {
            reject = fail;
        });
    };
    try {
        options.muted = true;
        f.p.onSettingsChanged({ saviMutedSites: {} }, 'local');
        await f.advance(4);
        expect(f.p.isCapturing()).toBe(false);
        expect((f.root.host as HTMLElement).hidden).toBe(true);
        expect(sent.filter((m) => m.command === 'savi-stop-capture')).toHaveLength(1);
        (f.p as any).deps.send = originalSend;
        options.muted = false;
        f.p.onSettingsChanged({ saviMutedSites: {} }, 'local');
        await f.advance(2);
        reject(Error('old configuration'));
        await f.advance(12);
        expect((f.root.host as HTMLElement).hidden).toBe(false);
        expect(f.p.isCapturing()).toBe(true);
        expect(sent.filter((m) => m.command === 'savi-start-capture')).toHaveLength(2);
    } finally {
        f.p.stop();
    }
});

it('uses changed recording preferences for the next item', async () => {
    const options = { autoCapture: true };
    const f = await autoFixture(options);
    try {
        f.play();
        await f.advance(12);
        options.autoCapture = false;
        f.p.onSettingsChanged({ saviAudioRecording: {} }, 'local');
        await f.advance(2);
        expect(f.p.isCapturing()).toBe(true);
        document.querySelector('a')!.href = '/episode/abcdefghijklmnopqrstuv';
        await f.advance(1);
        f.importLines();
        await f.advance(12);
        expect(sent.filter((m) => m.command === 'savi-stop-capture')).toHaveLength(1);
        expect(sent.filter((m) => m.command === 'savi-start-capture')).toHaveLength(1);
    } finally {
        f.p.stop();
    }
});

it('saves automatically when the media ends', async () => {
    const f = await autoFixture();
    f.play();
    await f.advance(12);
    Object.defineProperty(f.media, 'ended', { value: true });
    Object.defineProperty(f.media, 'paused', { value: true, writable: true });
    jest.advanceTimersByTime(250);
    await settle();
    await settle();
    expect(sent.filter((m) => m.command === 'savi-stop-capture')).toHaveLength(1);
    f.p.stop();
});
it('uses the daemon segment operation wire contract when recording starts and pauses', async () => {
    const p = new SpotifyPanel({ send, settings: async () => ({ lang: 'ja', enabled: true, muted: false }) });
    const segment = { segmentId: 's0', mediaTimeMs: 12500, rate: 1 };
    (p as any).captureId = `spotify:episode:${id}`;
    (p as any).enqueueOps([{ type: 'segment-start', segment }, { type: 'segment-end' }]);
    await (p as any).captureChain;
    expect(sent.find((m) => m.command === 'savi-playback-state')).toEqual({
        command: 'savi-playback-state',
        episodeId: `spotify:episode:${id}`,
        batchId: 1,
        ops: [{ op: 'segment-start', segment }, { op: 'segment-end' }],
    });
});

it('automatically captures the playing episode from native timestamp groups without an API payload', async () => {
    const f = await autoFixture({ native: true });
    const link = document.querySelector('a')!;
    link.href = `/episode/${id}`;
    window.history.replaceState({}, '', `/episode/${id}`);
    const transcript = document.createElement('div');
    transcript.id = 'transcript-panel';
    transcript.setAttribute('role', 'tabpanel');
    transcript.innerHTML = `<button>0:00</button><span data-encore-id="text" dir="auto">こんにちは。</span>
      <span data-savi-spotify-translation lang="en">Hello.</span><button>0:10</button>
      <span data-encore-id="text" dir="auto">最後。</span>`;
    document.body.append(transcript);
    f.play();
    await f.advance(12);
    const starts = sent.filter((m) => m.command === 'savi-start-capture');
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ episodeId: `spotify:episode:${id}`, manuallyRequested: false });
    expect(starts[0].subtitles).toContain('00:00:00,000 --> 00:00:10,000');
    expect(starts[0].subtitles).toContain('こんにちは。');
    expect(starts[0].subtitles).not.toContain('Hello');
    f.p.stop();
});

it('minimizes and reopens the menu without stopping an active recording', async () => {
    const f = await autoFixture();
    f.play();
    await f.advance(12);
    const toggle = f.root.querySelector<HTMLButtonElement>('[aria-label="Savi learning menu"]')!;
    toggle.click();
    const close = f.root.querySelector<HTMLButtonElement>('[aria-label="Minimize Savi"]')!;
    expect(close).not.toBeNull();
    expect(close.hidden).toBe(false);
    close.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(close.hidden).toBe(true);
    expect(sent.some((m) => m.command === 'savi-stop-capture')).toBe(false);
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(close.hidden).toBe(false);
    f.p.stop();
});

it('owns its capture until finishing has drained the pending playback chain', async () => {
    const f = await autoFixture();
    f.play();
    await f.advance(12);
    expect(f.p.isCapturing()).toBe(true);
    let release!: () => void;
    (f.p as any).captureChain = new Promise<void>((resolve) => {
        release = resolve;
    });
    const finish = (f.p as any).finishCapture();
    expect(f.p.isCapturing()).toBe(true);
    release();
    await finish;
    expect(f.p.isCapturing()).toBe(false);
    f.p.stop();
});

it('stops the matching controller on ownership handoff without reclaiming or finishing the new owner', async () => {
    const f = await autoFixture();
    f.play();
    await f.advance(12);
    expect(f.p.isCapturing()).toBe(true);
    f.p.captureEnded({
        command: 'savi-capture-ended',
        src: 'https://open.spotify.com/track/abcdefghijklmnopqrstuv',
        ok: false,
        expired: false,
        reason: 'ownership-transferred',
    });
    expect(f.p.isCapturing()).toBe(true);
    f.p.captureEnded({
        command: 'savi-capture-ended',
        src: `https://open.spotify.com/track/${id}`,
        ok: false,
        expired: false,
        reason: 'ownership-transferred',
    });
    expect(f.p.isCapturing()).toBe(false);
    expect(Array.from(f.root.querySelectorAll('button')).some((b) => b.textContent === 'Record audio')).toBe(true);
    await f.advance(140);
    expect(sent.filter((m) => m.command === 'savi-start-capture')).toHaveLength(1);
    expect(sent.filter((m) => m.command === 'savi-stop-capture')).toHaveLength(0);
    f.p.stop();
});

it.each([true, false])('preserves a newer same-item recording when the old save result arrives (ok=%s)', async (ok) => {
    const f = await autoFixture();
    f.play();
    await f.advance(12);
    f.p.captureEnded({
        command: 'savi-capture-ended',
        src: `https://open.spotify.com/track/${id}`,
        ok,
        info: { totalLines: 1 },
    });
    expect(f.p.isCapturing()).toBe(true);
    await f.advance(12);
    expect(sent.filter((m) => m.command === 'savi-start-capture')).toHaveLength(1);
    f.p.stop();
});

it('allows automatic capture again after idle expiry without treating it as a deliberate stop', async () => {
    const f = await autoFixture();
    f.play();
    await f.advance(12);
    f.p.captureEnded({
        command: 'savi-capture-ended',
        src: `https://open.spotify.com/track/${id}`,
        ok: false,
        expired: true,
    });
    expect(f.p.isCapturing()).toBe(false);
    await f.advance(140);
    expect(sent.filter((m) => m.command === 'savi-start-capture').length).toBeGreaterThan(1);
    f.p.stop();
});

it.each(['sessionGone', 'ownerAbsent', 'notOwner'])(
    'handles reordered playback ownership response %s without confusing expiry and transfer',
    async (result) => {
        const f = await autoFixture();
        f.play();
        await f.advance(12);
        const panel = f.p as any;
        panel.deps.send = async () => ({ ok: false, [result]: true });
        panel.enqueueOps([{ type: 'segment-end' }]);
        await panel.captureChain;
        expect(f.p.isCapturing()).toBe(false);
        if (result === 'sessionGone')
            f.p.captureEnded({
                command: 'savi-capture-ended',
                src: `https://open.spotify.com/track/${id}`,
                ok: false,
                expired: true,
            });
        // Restore the real fixture's start responses before checking re-arming.
        panel.deps.send = async (message: any) => {
            await send(message);
            return message.command === 'savi-start-capture'
                ? { started: true, audio: { state: 'recording' } }
                : { ok: true };
        };
        await f.advance(140);
        expect(sent.filter((m) => m.command === 'savi-start-capture').length > 1).toBe(result === 'sessionGone');
        f.p.stop();
    }
);

it.each(['playing', 'paused', 'different item'])(
    'rebuilds stale Spotify boundaries from live playback when %s',
    async (playback) => {
        const f = await autoFixture();
        f.play();
        await f.advance(12);
        const panel = f.p as any;
        await panel.captureChain;
        const initialBatch = sent.filter((m) => m.command === 'savi-playback-state').at(-1)!;
        let resolveFirst!: (value: unknown) => void;
        const sendBatch = jest
            .fn()
            .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
            .mockResolvedValue({ ok: true });
        panel.deps.send = sendBatch;
        panel.enqueueOps([{ type: 'segment-end' }]);
        await settle();
        const oldSegment = { segmentId: 'outdated', mediaTimeMs: 250, rate: 1 };
        panel.enqueueOps([{ type: 'segment-start', segment: oldSegment }]);
        f.media.currentTime += 0.25;
        if (playback === 'paused') Object.defineProperty(f.media, 'paused', { value: true });
        if (playback === 'different item') document.querySelector('a')!.href = '/episode/abcdefghijklmnopqrstuv';
        resolveFirst({ ok: false, staleSeq: true, sequenceResynced: true });
        await panel.captureChain;

        expect(sendBatch).toHaveBeenCalledTimes(2);
        const [[stale], [recovery]] = sendBatch.mock.calls;
        expect(stale.batchId).toBeGreaterThan(initialBatch.batchId);
        expect(recovery).toMatchObject({
            episodeId: stale.episodeId,
            generation: stale.generation,
            batchId: stale.batchId + 2,
            sequenceRecovery: true,
        });
        if (playback === 'playing') {
            expect(recovery.ops).toEqual([
                { op: 'segment-end' },
                {
                    op: 'segment-start',
                    segment: { segmentId: expect.any(String), mediaTimeMs: f.media.currentTime * 1000, rate: 1 },
                },
            ]);
            expect(recovery.ops[1].segment.segmentId).not.toBe(initialBatch.ops.at(-1).segment.segmentId);
        } else {
            expect(recovery.ops).toEqual([{ op: 'segment-end' }]);
        }
        f.p.stop();
    }
);

it('retires Spotify capture on terminal staleness without stopping another owner', async () => {
    const f = await autoFixture();
    f.play();
    await f.advance(12);
    const panel = f.p as any;
    await panel.captureChain;
    const originalSend = panel.deps.send;
    panel.deps.send = async (message: any) => {
        if (message.command !== 'savi-playback-state') return originalSend(message);
        sent.push(message);
        return { ok: false, staleSeq: true };
    };
    const oldEpisode = panel.captureId;
    panel.enqueueOps([{ type: 'segment-end' }]);
    await panel.finishCapture();
    expect(f.p.isCapturing()).toBe(false);
    expect(panel.deliberatelyStopped.has(oldEpisode)).toBe(true);
    expect(f.root.textContent).toContain('Recording updates were rejected.');
    expect(sent.some((m) => m.command === 'savi-stop-capture')).toBe(false);
    await f.advance(12);
    expect(sent.filter((m) => m.command === 'savi-start-capture')).toHaveLength(1);
    f.p.stop();
});

it('ignores a stale reply for a retired Spotify owner', async () => {
    const p = new SpotifyPanel({ send, settings: async () => ({ lang: 'ja', enabled: true, muted: false }) });
    const panel = p as any;
    let resolveFirst!: (value: unknown) => void;
    const sendBatch = jest
        .fn()
        .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
        .mockResolvedValue({ ok: true });
    panel.deps.send = sendBatch;
    const episodeId = `spotify:episode:${id}`;
    panel.captureId = episodeId;
    panel.captureGeneration = 'old';
    panel.enqueueOps([{ type: 'segment-end' }]);
    await settle();
    panel.enqueueOps([{ type: 'segment-end' }]);
    panel.releaseLocalCapture(false);
    panel.captureId = episodeId;
    panel.captureGeneration = 'new';
    panel.enqueueOps([{ type: 'segment-end' }]);
    resolveFirst({ ok: false, staleSeq: true, sequenceResynced: true });
    await panel.captureChain;
    expect(sendBatch.mock.calls.map(([batch]) => [batch.generation, batch.batchId])).toEqual([
        ['old', 1],
        ['new', 3],
    ]);
    expect(p.isCapturing()).toBe(true);
});
