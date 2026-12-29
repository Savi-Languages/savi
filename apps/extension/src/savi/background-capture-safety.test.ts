import { capture, message, owner, oldSession } from './background-capture-safety.testFixtures';
import { captureState, finishCapture, startCapture, postPlaybackState } from './capture/daemon-client';

it('blocks a second tab and keeps popup Recording when the existing owner is silent', async () => {
    capture.send.mockImplementation(() => new Promise(() => {}));
    expect(
        await capture.handler._startCapture({ ...message, episodeId: 'episode-b' }, { ...owner, tab: { id: 9 } })
    ).toMatchObject({ started: false, errorCode: 'already-capturing' });
    expect(await capture.handler._captureState()).toMatchObject({ active: true, tabId: 7 });
    expect(finishCapture).not.toHaveBeenCalled();
    expect(startCapture).not.toHaveBeenCalled();
    expect(capture.stored).toEqual(oldSession());
});
it('resumes the same episode after a real document reload and updates owner metadata', async () => {
    expect(await capture.handler._startCapture(message, { ...owner, documentId: 'reloaded' })).toMatchObject({
        started: true,
    });
    expect(finishCapture).not.toHaveBeenCalled();
    expect(capture.stored.documentId).toBe('reloaded');
});
it('serializes concurrent starts so the handshake cannot grant duplicate ownership', async () => {
    capture.stored = undefined;
    const results = await Promise.all([
        capture.handler._startCapture(message, owner),
        capture.handler._startCapture(message, owner),
    ]);
    expect(results.map((r: any) => r.started)).toEqual([true, false]);
    expect(startCapture).toHaveBeenCalledTimes(1);
});
it('notifies the original document before allowing another episode after reload', async () => {
    const order: string[] = [];
    (finishCapture as jest.Mock).mockImplementation(async () => {
        order.push('finish');
        return {};
    });
    capture.send.mockImplementation(async () => {
        order.push('notify');
    });
    (startCapture as jest.Mock).mockImplementation(async () => {
        order.push('start');
        return { captureId: 'episode-b' };
    });
    expect(
        await capture.handler._startCapture(
            { ...message, episodeId: 'episode-b' },
            { ...owner, documentId: 'reloaded' }
        )
    ).toMatchObject({ started: true });
    expect(order).toEqual(['finish', 'notify', 'start']);
    expect(capture.send).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ message: expect.objectContaining({ command: 'savi-capture-ended' }) }),
        { documentId: 'original' }
    );
});
it('starts after saving a reloaded document even if its old message listener is gone', async () => {
    capture.send.mockRejectedValue(new Error('Receiving end does not exist'));
    expect(
        await capture.handler._startCapture(
            { ...message, episodeId: 'episode-b' },
            { ...owner, documentId: 'reloaded' }
        )
    ).toMatchObject({ started: true });
    expect(finishCapture).toHaveBeenCalledTimes(1);
    expect(capture.send).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ message: expect.objectContaining({ ok: true, generation: 'original-generation' }) }),
        { documentId: 'original' }
    );
    expect(capture.stored).toMatchObject({ episodeId: 'episode-b', documentId: 'reloaded' });
});
it('retains the previous session and refuses a new start when saving it fails', async () => {
    (finishCapture as jest.Mock).mockRejectedValue(new Error('offline'));
    expect(
        await capture.handler._startCapture(
            { ...message, episodeId: 'episode-b' },
            { ...owner, documentId: 'reloaded' }
        )
    ).toMatchObject({ started: false });
    expect(startCapture).not.toHaveBeenCalled();
    expect(capture.stored).toEqual(oldSession());
});

it('does not wait for a notification reply after the old recording was saved', async () => {
    capture.send.mockImplementation(() => new Promise(() => {}));
    expect(
        await capture.handler._startCapture(
            { ...message, episodeId: 'episode-b' },
            { ...owner, documentId: 'reloaded' }
        )
    ).toMatchObject({ started: true });
    expect(finishCapture).toHaveBeenCalledTimes(1);
});

it.each([undefined, 'episode-a'])(
    'rejects a stale other-tab Stop, with or without episode id (%s)',
    async (episode) => {
        expect(await capture.handler._stopCapture(episode, { ...owner, tab: { id: 9 } })).toMatchObject({
            stopped: false,
        });
        expect(capture.stored).toEqual(oldSession());
        expect(finishCapture).not.toHaveBeenCalled();
    }
);
it.each([{ documentId: 'old-document' }, { frameId: 3 }])(
    'rejects same-tab Stops from a different document/frame: %j',
    async (context) => {
        expect(await capture.handler._stopCapture(undefined, { ...owner, ...context })).toMatchObject({
            stopped: false,
        });
        expect(capture.stored).toEqual(oldSession());
    }
);
it('rejects a previous episode Stop from the current tab and document', async () => {
    expect(await capture.handler._stopCapture('previous-episode', owner)).toMatchObject({ stopped: false });
    expect(capture.stored).toEqual(oldSession());
    expect(finishCapture).not.toHaveBeenCalled();
});
it('rejects an old generation Stop even within the current document and episode', async () => {
    expect(await capture.handler._stopCapture('episode-a', owner, 'previous-generation')).toMatchObject({
        stopped: false,
    });
    expect(capture.stored).toEqual(oldSession());
});
it.each([owner, {}])('accepts current owner and explicit popup Stop: %j', async (sender) => {
    expect(await capture.handler._stopCapture(undefined, sender)).toMatchObject({ stopped: true });
    expect(capture.stored).toBeUndefined();
    expect(finishCapture).toHaveBeenCalledTimes(1);
});
it('notifies a swept owner and rejects its later unscoped Stop without ending the new recording', async () => {
    (captureState as jest.Mock).mockResolvedValue([]);
    expect(
        await capture.handler._startCapture(
            { ...message, episodeId: 'episode-b' },
            { ...owner, tab: { id: 9 }, documentId: 'new-tab' }
        )
    ).toMatchObject({ started: true });
    expect(capture.send).toHaveBeenCalledWith(
        7,
        expect.objectContaining({
            message: expect.objectContaining({ reason: 'ownership-transferred', generation: 'original-generation' }),
        }),
        { documentId: 'original' }
    );
    expect(await capture.handler._stopCapture(undefined, owner)).toMatchObject({ stopped: false });
    expect(capture.stored.episodeId).toBe('episode-b');
    expect(finishCapture).not.toHaveBeenCalled();
});
it('returns notOwner to stale playback rather than letting it feed a newer recording', async () => {
    expect(
        await capture.handler._playbackState({ episodeId: 'episode-a', ops: [] }, { ...owner, tab: { id: 9 } })
    ).toEqual({
        ok: false,
        notOwner: true,
    });
});

it('reports idle expiry rather than an ownership handoff when reconciling popup state', async () => {
    (captureState as jest.Mock).mockResolvedValue([]);
    expect(await capture.handler._captureState()).toEqual({ active: false });
    expect(capture.send).toHaveBeenCalledWith(
        7,
        expect.objectContaining({
            message: expect.objectContaining({ expired: true, reason: undefined, generation: 'original-generation' }),
        }),
        { documentId: 'original' }
    );
});
it('cannot clear a newer recording when an old popup status request finishes late', async () => {
    (captureState as jest.Mock).mockImplementation(async () => {
        capture.stored = { ...oldSession(), generation: 'newer', episodeId: 'episode-b' };
        return ['episode-b'];
    });
    expect(await capture.handler._captureState()).toMatchObject({ active: true, episodeId: 'episode-b' });
    expect(capture.stored.generation).toBe('newer');
    expect(capture.send).not.toHaveBeenCalled();
});
it.each([{ documentId: 'old' }, { frameId: 3 }])(
    'rejects non-owner playback context before mutating sequence: %j',
    async (context) => {
        expect(
            await capture.handler._playbackState({ episodeId: 'episode-a', ops: [] }, { ...owner, ...context })
        ).toEqual({
            ok: false,
            notOwner: true,
        });
        expect(capture.stored.seq).toBe(0);
    }
);
it('rejects old-generation playback without changing the new take sequence', async () => {
    expect(await capture.handler._playbackState({ episodeId: 'episode-a', generation: 'old', ops: [] }, owner)).toEqual(
        {
            ok: false,
            notOwner: true,
        }
    );
    expect(capture.stored.seq).toBe(0);
});

it('distinguishes absent ownership from a competing owner during idle recovery', async () => {
    capture.stored = undefined;
    expect(await capture.handler._playbackState({ generation: 'old', ops: [] }, owner)).toEqual({
        ok: false,
        ownerAbsent: true,
    });
});
it('remembers a Stop while signed out and finishes it before the next same-episode start', async () => {
    capture.handler._daemonConfig = async () => undefined;
    expect(await capture.handler._stopCapture('episode-a', owner, 'original-generation')).toMatchObject({
        stopped: false,
    });
    expect(capture.stored.stopRequested).toBe(true);
    capture.handler._daemonConfig = async () => ({ baseUrl: 'http://localhost:14074', token: 'test' });
    expect(await capture.handler._startCapture(message, owner)).toMatchObject({ started: true });
    expect(finishCapture).toHaveBeenCalledTimes(1);
    expect(capture.stored.stopRequested).toBeUndefined();
});
it('preserves a pending signed-out Stop when the later finish fails', async () => {
    capture.stored.stopRequested = true;
    (finishCapture as jest.Mock).mockRejectedValue(new Error('offline'));
    expect(await capture.handler._startCapture(message, owner)).toMatchObject({ started: false });
    expect(capture.stored.stopRequested).toBe(true);
    expect(finishCapture).toHaveBeenCalledTimes(1);
    expect(startCapture).not.toHaveBeenCalled();
});
it('returns a typed already-stopped result for an idempotent Stop retry', async () => {
    capture.stored = undefined;
    expect(await capture.handler._stopCapture('episode-a', owner, 'original-generation')).toMatchObject({
        stopped: false,
        alreadyStopped: true,
    });
});

it('recovers an expired take after the notification is lost or reordered, but not an explicit Stop', async () => {
    (captureState as jest.Mock).mockResolvedValue([]);
    await capture.handler._captureState();
    expect(capture.stored).toBeUndefined();
    expect(
        await capture.handler._playbackState(
            { episodeId: 'episode-a', generation: 'original-generation', ops: [] },
            owner
        )
    ).toEqual({ ok: false, sessionGone: true });
    capture.retired.expired = false;
    expect(
        await capture.handler._playbackState(
            { episodeId: 'episode-a', generation: 'original-generation', ops: [] },
            owner
        )
    ).toEqual({ ok: false, ownerAbsent: true });
    capture.retired.expired = true;
    expect(
        await capture.handler._playbackState({ episodeId: 'episode-a', generation: 'other', ops: [] }, owner)
    ).toEqual({
        ok: false,
        ownerAbsent: true,
    });
});
it('persists explicit Stop retirement so late playback cannot restart it', async () => {
    await capture.handler._stopCapture('episode-a', owner, 'original-generation');
    expect(capture.retired.expired).toBe(false);
    expect(
        await capture.handler._playbackState(
            { episodeId: 'episode-a', generation: 'original-generation', ops: [] },
            owner
        )
    ).toEqual({ ok: false, ownerAbsent: true });
});

it.each([false, true])(
    'preserves signed-out Stop over an idle sweep (Stop arrives during status=%s)',
    async (duringStatus) => {
        if (!duringStatus) capture.stored.stopRequested = true;
        (captureState as jest.Mock).mockImplementation(async () => {
            if (duringStatus) capture.stored = { ...capture.stored, stopRequested: true };
            return [];
        });
        expect(await capture.handler._captureState()).toEqual({ active: false });
        expect(capture.retired.expired).toBe(false);
        expect(capture.send).toHaveBeenCalledWith(
            7,
            expect.objectContaining({ message: expect.objectContaining({ expired: false }) }),
            { documentId: 'original' }
        );
        expect(
            await capture.handler._playbackState(
                { episodeId: 'episode-a', generation: 'original-generation', ops: [] },
                owner
            )
        ).toEqual({ ok: false, ownerAbsent: true });
    }
);

it('honors a signed-out Stop received while a playback expiry response was in flight', async () => {
    (postPlaybackState as jest.Mock).mockImplementation(async () => {
        capture.stored = { ...capture.stored, stopRequested: true };
        return { ok: false, sessionGone: true };
    });
    expect(
        await capture.handler._playbackState(
            { episodeId: 'episode-a', generation: 'original-generation', ops: [] },
            owner
        )
    ).toEqual({ ok: false, ownerAbsent: true });
    expect(capture.retired.expired).toBe(false);
    expect(capture.send).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ message: expect.objectContaining({ expired: false }) }),
        { documentId: 'original' }
    );
});
