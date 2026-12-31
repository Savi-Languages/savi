import UpdatePositionHandler from './update-position-handler';
import { positionKey, recordPendingUpdate, readUpdateNotice } from '@/services/update-alert';
beforeAll(() => {
    Object.defineProperty(global, 'crypto', { configurable: true, value: require('crypto').webcrypto });
    Object.assign(globalThis, { TextEncoder: require('util').TextEncoder });
});

const fixture = async () => {
    const values: Record<string, any> = { pending: 2, 'soak.clip.example': 1 };
    const position = { seconds: 5.421, savedAt: Date.now(), salt: 'e'.repeat(32), fingerprint: 'a'.repeat(64) };
    const local = {
        get: async () => ({ ...values }),
        set: async (data: object) => Object.assign(values, data),
        remove: async (key: string) => {
            delete values[key];
        },
    };
    const video = { id: 1, subscribed: true, synced: true, loadedSubtitles: true, src: 'file:///private/video.mp4' };
    const tabs = {
        query: jest.fn().mockResolvedValue([{ id: 1 }]),
        sendMessage: jest.fn().mockResolvedValue({ ok: true, position }),
    };
    const activeVideoElements = jest.fn().mockResolvedValue([video, { ...video, id: 2 }]);
    const capture = jest.fn().mockResolvedValue({});
    const alarms = { create: jest.fn(), clear: jest.fn() };
    const runtime = {
        getURL: (path: string) => 'chrome-extension://synthetic' + path,
        getManifest: () => ({ version: '1.2.3' }),
        id: 'synthetic',
    };
    Object.assign(globalThis, { browser: { runtime, storage: { local, session: { get: capture } }, tabs, alarms } });
    await recordPendingUpdate('1.2.4');
    const handler = new UpdatePositionHandler({ activeVideoElements } as any);
    const request = (action: string, salt?: string, url = runtime.getURL('/popup-ui.html')) =>
        new Promise<any>((resolve) => {
            const handled = handler.handle(
                {
                    sender: 'savi-popup',
                    message: { command: 'savi-update-position', action, salt, version: '1.2.4' },
                } as any,
                { id: runtime.id, url },
                resolve
            );
            if (!handled) resolve({ ok: false });
        });
    return { values, position, request, tabs, activeVideoElements, video, capture, alarms, handler, local };
};

test('only the popup can save, and a missing frame or stale popup cannot consume the position', async () => {
    const { request, tabs, values, position, alarms } = await fixture();
    expect(await request('save', undefined, 'https://unrelated.invalid/')).toEqual({ ok: false });
    expect(tabs.sendMessage).not.toHaveBeenCalled();
    expect(await request('save')).toEqual({ ok: true });
    expect(values[positionKey]).toEqual({ guest: position });
    expect(alarms.create).toHaveBeenCalled();
    expect(tabs.sendMessage).toHaveBeenCalledWith(
        1,
        expect.objectContaining({
            src: 'file:///private/video.mp4',
            sender: 'savi-extension-to-video',
        }),
        { frameId: 0 }
    );
    expect(JSON.stringify(values)).not.toContain('private');
    expect(await request('save')).toEqual({ ok: false });
    expect(await request('forget', 'wrong')).toEqual({ ok: false });
    expect(await request('restore', 'wrong')).toEqual({ ok: false });
    tabs.sendMessage.mockRejectedValueOnce(Error('file:///private/video.mp4'));
    expect(await request('restore', position.salt)).toEqual({ ok: false });
    expect(values[positionKey]).toEqual({ guest: position });
    tabs.sendMessage.mockResolvedValueOnce({ ok: true });
    const results = await Promise.all([request('restore', position.salt), request('restore', position.salt)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(tabs.sendMessage).toHaveBeenCalledTimes(3);
    expect(values[positionKey]).toBeUndefined();
    expect(values.pending).toBe(2);
    expect(values['soak.clip.example']).toBe(1);
});

test('a busy capture, ambiguous video, or absent tab blocks a checkpoint', async () => {
    const { request, video, tabs, values, activeVideoElements, capture } = await fixture();
    activeVideoElements.mockResolvedValueOnce([video, { ...video, src: 'second' }]);
    expect(await request('save')).toEqual({ ok: false });
    tabs.query.mockResolvedValueOnce([]);
    expect(await request('save')).toEqual({ ok: false });
    capture.mockResolvedValueOnce({ saviCaptureSession: { active: true } });
    expect(await request('save')).toEqual({ ok: false });
    expect(tabs.sendMessage).not.toHaveBeenCalled();
    expect(values[positionKey]).toBeUndefined();
});

test('an account change hides the previous position and prevents restoring or deleting it', async () => {
    const { request, values, position } = await fixture();
    values.saviAccount = { userId: 'first-user' };
    expect(await request('save')).toEqual({ ok: true });
    expect(JSON.stringify(values[positionKey])).not.toContain('first-user');
    values.saviAccount = { userId: 'another-user' };
    expect((await readUpdateNotice()).position).toBeUndefined();
    expect(await request('forget', position.salt)).toEqual({ ok: false });
    expect(await request('restore', position.salt)).toEqual({ ok: false });
    expect(await request('save')).toEqual({ ok: true });
    expect(await request('forget', position.salt)).toEqual({ ok: true });
    values.saviAccount = { userId: 'first-user' };
    expect((await readUpdateNotice()).position).toEqual(position);
});

test('a delayed expiry sweep cannot erase a newer save', async () => {
    const { request, handler, local, position } = await fixture();
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => {
        started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    jest.spyOn(local, 'get').mockImplementationOnce(async () => {
        started();
        await gate;
        return { [positionKey]: { guest: { ...position, savedAt: 0 } } };
    });
    const sweep = handler.scheduleExpiry();
    await waiting;
    const saving = request('save');
    await new Promise((resolve) => setTimeout(resolve, 5));
    release();
    await sweep;
    expect(await saving).toEqual({ ok: true });
    expect((await readUpdateNotice()).position).toEqual(position);
});

test('expired markers are removed, live ones are scheduled again, forgetting never seeks', async () => {
    const { request, values, position, handler, tabs } = await fixture();
    values[positionKey] = { guest: { ...position, savedAt: 0 } };
    await handler.scheduleExpiry();
    expect(values[positionKey]).toBeUndefined();
    values[positionKey] = { guest: position };
    await handler.scheduleExpiry();
    expect(values[positionKey]).toEqual({ guest: position });
    expect(await request('forget', position.salt)).toEqual({ ok: true });
    expect(tabs.sendMessage).not.toHaveBeenCalled();
    expect(values[positionKey]).toBeUndefined();
});
