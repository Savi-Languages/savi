import * as updates from './update-alert';

const setup = () => {
    const data: Record<string, unknown> = {};
    const local = {
        get: async (query: unknown) => ({
            ...(query && typeof query === 'object' && !Array.isArray(query) ? query : {}),
            ...data,
        }),
        set: async (values: Record<string, unknown>) => Object.assign(data, values),
        remove: async (keys: string | string[]) => [keys].flat().forEach((k) => delete data[k]),
    };
    Object.assign(globalThis, {
        browser: { storage: { local }, runtime: { getManifest: () => ({ version: '1.2.3' }), reload: jest.fn() } },
    });
    return data;
};

test('the installed-version notice still appears only once', async () => {
    setup();
    await updates.enqueueUpdateAlert();
    expect(await updates.shouldShowUpdateAlert()).toBe(true);
    expect(await updates.shouldShowUpdateAlert()).toBe(false);
    await updates.enqueueUpdateAlert();
    expect(await updates.shouldShowUpdateAlert()).toBe(false);
});

test('later is version-specific, does not reload, and installation clears the pending notice only', async () => {
    const data = setup();
    await updates.recordPendingUpdate('1.2.4');
    await updates.deferUpdate('1.2.4');
    expect(await updates.readUpdateNotice()).toMatchObject({ version: '1.2.4', deferred: true });
    await updates.recordPendingUpdate('1.2.5');
    await updates.deferUpdate('1.2.4');
    expect(await updates.readUpdateNotice()).toMatchObject({ version: '1.2.5', deferred: false });
    data['soak.update.position'] = { synthetic: 1 };
    await updates.enqueueUpdateAlert();
    expect((await updates.readUpdateNotice()).version).toBeUndefined();
    expect(data['soak.update.position']).toEqual({ synthetic: 1 });
    expect(browser.runtime.reload).not.toHaveBeenCalled();
});

test('malformed, already installed and expired records are not offered', async () => {
    const data = setup();
    for (const version of ['1.2.3', 'token=hidden', '1.2.3.4.5', '', '1.2.4/path'])
        await updates.recordPendingUpdate(version);
    expect((await updates.readUpdateNotice()).version).toBeUndefined();
    const sample = { seconds: 3.54, salt: 'f'.repeat(32), fingerprint: 'e'.repeat(64), savedAt: Date.now() };
    for (const invalid of [
        { savedAt: Date.now() - 86400000 },
        { savedAt: Date.now() + 50000 },
        { seconds: -1 },
        { seconds: Infinity },
        { salt: 'token' },
        { fingerprint: 'file:///private' },
    ]) {
        data['soak.update.position'] = { guest: { ...sample, ...invalid } };
        expect((await updates.readUpdateNotice()).position).toBeUndefined();
    }
    data['soak.update.position'] = { guest: sample };
    expect((await updates.readUpdateNotice()).position).toEqual(sample);
});
