import { capture, message, owner, oldSession } from './background-capture-safety.testFixtures';
import { finishCapture, postSubtitles, postPlaybackState } from './capture/daemon-client';

// The daemon keeps last_seq on same-capture start/re-arm. A new local owner
// generation does not reset that audio-engine sequence.
it('continues the daemon sequence after a same-episode document reload', async () => {
    capture.stored.seq = 42;
    const reloaded = { ...owner, documentId: 'reloaded' };
    const response = await capture.handler._startCapture(message, reloaded);
    expect(response.started).toBe(true);
    await capture.handler._playbackState(
        { episodeId: message.episodeId, generation: response.generation, ops: [] },
        reloaded
    );
    expect(postPlaybackState).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ seq: 43 }));
});

it('preserves an allocated batch while reload replaces its owner and its HTTP request is in flight', async () => {
    capture.stored.seq = 42;
    let acknowledge!: (value: any) => void;
    let reached!: () => void;
    const sent = new Promise<void>((resolve) => {
        reached = resolve;
    });
    (postPlaybackState as jest.Mock).mockImplementationOnce(() => {
        reached();
        return new Promise((resolve) => {
            acknowledge = resolve;
        });
    });
    const oldPlayback = capture.handler._playbackState(
        { episodeId: message.episodeId, generation: capture.stored.generation, ops: [] },
        owner
    );
    await sent;
    const reloaded = { ...owner, documentId: 'reloaded' };
    const response = await capture.handler._startCapture(message, reloaded);
    const newPlayback = capture.handler._playbackState(
        { episodeId: message.episodeId, generation: response.generation, ops: [] },
        reloaded
    );
    acknowledge({ ok: true });
    await Promise.all([oldPlayback, newPlayback]);
    expect((postPlaybackState as jest.Mock).mock.calls.map((call) => call[1].seq)).toEqual([43, 44]);
});

it('keeps the sequence through a failed resume handshake and its retry', async () => {
    capture.stored.seq = 42;
    (postSubtitles as jest.Mock).mockRejectedValueOnce(new Error('lost reply'));
    const reloaded = { ...owner, documentId: 'reloaded' };
    expect(await capture.handler._startCapture(message, reloaded)).toMatchObject({ started: false });
    const response = await capture.handler._startCapture(message, reloaded);
    await capture.handler._playbackState(
        { episodeId: message.episodeId, generation: response.generation, ops: [] },
        reloaded
    );
    expect(postPlaybackState).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ seq: 43 }));
});

it('raises a fresh-profile cursor without replaying stale historical segment boundaries', async () => {
    (postPlaybackState as jest.Mock).mockResolvedValueOnce({
        ok: false,
        staleSeq: true,
        lastSeq: 800,
        audio: 'recording',
    });
    const result = await capture.handler._playbackState(
        { ...message, generation: capture.stored.generation, ops: [{ op: 'segment-end' }] },
        owner
    );
    expect(result).toMatchObject({ ok: false, staleSeq: true, sequenceResynced: true });
    expect(postPlaybackState).toHaveBeenCalledTimes(1);
    expect(capture.sequence).toBeGreaterThanOrEqual(800);
    await capture.handler._playbackState(
        { ...message, generation: capture.stored.generation, sequenceRecovery: true, ops: [{ op: 'segment-end' }] },
        owner
    );
    expect((postPlaybackState as jest.Mock).mock.calls[1][1].seq).toBeGreaterThan(800);
    expect(finishCapture).not.toHaveBeenCalled();
});
it('retires a repeatedly stale owner without finishing another profile recording', async () => {
    (postPlaybackState as jest.Mock).mockResolvedValue({ ok: false, staleSeq: true, lastSeq: 800 });
    await capture.handler._playbackState({ ...message, ops: [] }, owner);
    (postPlaybackState as jest.Mock).mockResolvedValue({ ok: false, staleSeq: true, lastSeq: 1600 });
    expect(
        await capture.handler._playbackState(
            { ...message, sequenceRecovery: true, ops: [{ op: 'segment-end' }] },
            owner
        )
    ).toMatchObject({
        staleSeq: true,
        sequenceResynced: false,
    });
    expect(capture.stored).toBeUndefined();
    expect(finishCapture).not.toHaveBeenCalled();
});
it('surfaces an old daemon stale response instead of recutting forever', async () => {
    (postPlaybackState as jest.Mock).mockResolvedValue({ ok: false, staleSeq: true });
    expect(await capture.handler._playbackState({ ...message, ops: [] }, owner)).toMatchObject({
        staleSeq: true,
        sequenceResynced: false,
    });
    expect(capture.stored).toBeUndefined();
    expect(finishCapture).not.toHaveBeenCalled();
});
it('does not replay an applied boundary batch after its HTTP reply was lost', async () => {
    (postPlaybackState as jest.Mock)
        .mockRejectedValueOnce(new Error('timeout'))
        .mockImplementationOnce(async (_config, batch) => ({ ok: false, staleSeq: true, lastSeq: batch.seq }));
    expect(await capture.handler._playbackState({ ...message, ops: [{ op: 'segment-end' }] }, owner)).toMatchObject({
        ok: true,
    });
    expect((postPlaybackState as jest.Mock).mock.calls.map((call) => call[1].seq)).toEqual([1, 1]);
    expect(capture.stored).toBeDefined();
});
it('does not let an old stale response raise or retire the replacement owner', async () => {
    let resolve!: (value: any) => void;
    (postPlaybackState as jest.Mock).mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const pending = capture.handler._playbackState(
        { ...message, generation: capture.stored.generation, ops: [] },
        owner
    );
    while (!(postPlaybackState as jest.Mock).mock.calls.length) await Promise.resolve();
    capture.stored = { ...oldSession(), generation: 'replacement', seq: 999 };
    resolve({ ok: false, staleSeq: true, lastSeq: 800 });
    expect(await pending).toMatchObject({ notOwner: true });
    expect(capture.stored).toMatchObject({ generation: 'replacement', seq: 999 });
});

it('reuses the sequence for the same content batch after a lost worker reply', async () => {
    const batch = { ...message, generation: capture.stored.generation, batchId: 1, ops: [{ op: 'segment-end' }] };
    await capture.handler._playbackState(batch, owner);
    (postPlaybackState as jest.Mock).mockImplementation(async (_config, body) => ({
        ok: false,
        staleSeq: true,
        lastSeq: body.seq,
    }));
    expect(await capture.handler._playbackState(batch, owner)).toMatchObject({ ok: true });
    expect((postPlaybackState as jest.Mock).mock.calls.map((call) => call[1].seq)).toEqual([1, 1]);
});
it('does not post a delayed content batch that a newer batch superseded', async () => {
    const batch = { ...message, generation: capture.stored.generation, ops: [] };
    await capture.handler._playbackState({ ...batch, batchId: 1 }, owner);
    await capture.handler._playbackState({ ...batch, batchId: 2 }, owner);
    expect(await capture.handler._playbackState({ ...batch, batchId: 1 }, owner)).toMatchObject({ ok: true });
    expect(postPlaybackState).toHaveBeenCalledTimes(2);
});

it('repeats a lost resync reply without posting the stale content batch again', async () => {
    const batch = { ...message, generation: capture.stored.generation, batchId: 1, ops: [] };
    (postPlaybackState as jest.Mock).mockResolvedValue({ ok: false, staleSeq: true, lastSeq: 800 });
    expect(await capture.handler._playbackState(batch, owner)).toMatchObject({ sequenceResynced: true });
    expect(await capture.handler._playbackState(batch, owner)).toMatchObject({ sequenceResynced: true });
    expect(postPlaybackState).toHaveBeenCalledTimes(1);
});

it('resyncs a replayed batch when another profile advanced beyond its sequence', async () => {
    const batch = { ...message, generation: capture.stored.generation, batchId: 1, ops: [{ op: 'segment-end' }] };
    await capture.handler._playbackState(batch, owner);
    (postPlaybackState as jest.Mock).mockResolvedValue({ ok: false, staleSeq: true, lastSeq: 800 });
    expect(await capture.handler._playbackState(batch, owner)).toMatchObject({ ok: false, sequenceResynced: true });
    expect(capture.sequence).toBeGreaterThan(800);
});

it('keeps recording when a legacy daemon confirms Pause after a timed-out reply', async () => {
    (postPlaybackState as jest.Mock)
        .mockRejectedValueOnce(new Error('timeout after applying end'))
        .mockResolvedValueOnce({ ok: false, staleSeq: true, openSegment: null });
    expect(await capture.handler._playbackState({ ...message, ops: [{ op: 'segment-end' }] }, owner)).toMatchObject({
        ok: true,
    });
    expect((postPlaybackState as jest.Mock).mock.calls.map((call) => call[1].seq)).toEqual([1, 1]);
    expect(capture.stored).toBeDefined();
    expect(finishCapture).not.toHaveBeenCalled();
});

it('does not acknowledge a legacy worker replay while the rejected Pause left a segment open', async () => {
    const batch = { ...message, generation: capture.stored.generation, batchId: 1, ops: [{ op: 'segment-end' }] };
    (postPlaybackState as jest.Mock)
        .mockRejectedValueOnce(new Error('worker transport lost'))
        .mockRejectedValueOnce(new Error('worker transport lost'))
        .mockResolvedValueOnce({ ok: false, staleSeq: true, openSegment: 'old' });
    await capture.handler._playbackState(batch, owner);
    expect(await capture.handler._playbackState(batch, owner)).toMatchObject({
        ok: false,
        staleSeq: true,
        sequenceResynced: false,
    });
    expect(capture.stored).toBeUndefined();
    expect(finishCapture).not.toHaveBeenCalled();
});

it('gates queued seek boundaries and a lost resync reply until fresh playback is accepted', async () => {
    let resolve!: (value: any) => void;
    (postPlaybackState as jest.Mock).mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const batch = { ...message, generation: capture.stored.generation, batchId: 1, ops: [{ op: 'segment-end' }] };
    const first = capture.handler._playbackState(batch, owner);
    while (!(postPlaybackState as jest.Mock).mock.calls.length) await Promise.resolve();
    const seek = {
        ...batch,
        batchId: 2,
        ops: [{ op: 'segment-start', segment: { segmentId: 's1', mediaTimeMs: 30_000, rate: 1 } }],
    };
    const queued = capture.handler._playbackState(seek, owner);
    resolve({ ok: false, staleSeq: true, lastSeq: 800 });
    const resync = { ok: false, staleSeq: true, sequenceResynced: true };
    expect(await first).toMatchObject(resync);
    expect(await queued).toMatchObject(resync);
    expect(await capture.handler._playbackState(batch, owner)).toMatchObject(resync);
    expect(postPlaybackState).toHaveBeenCalledTimes(1);

    const fresh = {
        ...seek,
        batchId: 3,
        sequenceRecovery: true,
        ops: [
            { op: 'segment-end' },
            { op: 'segment-start', segment: { segmentId: 's2', mediaTimeMs: 45_000, rate: 1 } },
        ],
    };
    expect(await capture.handler._playbackState(fresh, owner)).toMatchObject({ ok: true });
    expect(await capture.handler._playbackState(seek, owner)).toMatchObject({ ok: true });
    expect(postPlaybackState).toHaveBeenCalledTimes(2);
    expect(postPlaybackState).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ seq: 801, ops: fresh.ops })
    );
    (postPlaybackState as jest.Mock).mockResolvedValueOnce({ ok: false, staleSeq: true, lastSeq: 801 });
    expect(await capture.handler._playbackState(fresh, owner)).toMatchObject({ ok: true });
    expect(await capture.handler._playbackState({ ...batch, batchId: 4 }, owner)).toMatchObject({ ok: true });
    expect(postPlaybackState).toHaveBeenCalledTimes(4);
    expect(capture.stored.sequenceRecoveryPending).toBe(false);
});

it('keeps Spotify recovery pending while another tab is audible', async () => {
    const episodeId = 'spotify:track:42';
    capture.stored = { ...capture.stored, episodeId, captureId: episodeId };
    const query = jest.fn().mockResolvedValue([{ id: 7 }, { id: 9 }]);
    (globalThis as any).browser.tabs.query = query;
    const batch = {
        ...message,
        episodeId,
        generation: capture.stored.generation,
        batchId: 1,
        ops: [{ op: 'segment-start', segment: { segmentId: 's0', mediaTimeMs: 10_000, rate: 1 } }],
    };
    (postPlaybackState as jest.Mock).mockResolvedValueOnce({ ok: false, staleSeq: true, lastSeq: 800 });
    expect(await capture.handler._playbackState(batch, owner)).toMatchObject({ sequenceResynced: true });
    expect(postPlaybackState).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ ops: [{ op: 'segment-end' }] })
    );
    const fresh = { ...batch, batchId: 2, sequenceRecovery: true };
    expect(await capture.handler._playbackState(fresh, owner)).toMatchObject({ ok: false, audio: 'off' });
    expect(postPlaybackState).toHaveBeenCalledTimes(1);
    expect(capture.stored.sequenceRecoveryPending).toBe(true);

    query.mockResolvedValue([{ id: 7 }]);
    expect(await capture.handler._playbackState({ ...fresh, batchId: 3 }, owner)).toMatchObject({ ok: true });
    expect(postPlaybackState).toHaveBeenCalledTimes(2);
    expect(capture.stored.sequenceRecoveryPending).toBe(false);
});
