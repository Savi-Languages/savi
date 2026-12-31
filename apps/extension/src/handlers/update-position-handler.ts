import type { Command, Message } from '@/lib';
import type TabRegistry from '@/services/tab-registry';
import { getCaptureSession } from '@/savi/capture/capture-session';
import {
    positionKey,
    positionLifetime,
    readUpdateNotice,
    updateProfile,
    validPosition,
    type UpdatePosition,
} from '@/services/update-alert';

export const updateExpiryAlarm = 'savi-update-position-expiry';

interface Request extends Message {
    action: 'save' | 'restore' | 'forget';
    salt?: string;
    version?: string;
}

// Single writer in the background worker. A stale popup cannot consume a newer save.
export default class UpdatePositionHandler {
    readonly sender = 'savi-popup';
    readonly command = 'savi-update-position';
    private mutations = Promise.resolve();

    private serial<T>(work: () => Promise<T>) {
        const result = this.mutations.then(work);
        this.mutations = result.then(
            () => {},
            () => {}
        );
        return result;
    }

    constructor(private readonly registry: Pick<TabRegistry, 'activeVideoElements'>) {}

    handle(command: Command<Message>, sender: Browser.runtime.MessageSender, sendResponse: (response?: any) => void) {
        if (sender.id !== browser.runtime.id || sender.url !== browser.runtime.getURL('/popup-ui.html')) {
            sendResponse({ ok: false });
            return false;
        }
        this.serial(() => this.execute(command.message as Request))
            .catch(() => false)
            .then((ok) => sendResponse({ ok }));
        return true;
    }

    scheduleExpiry() {
        return this.serial(() => this.writePositions());
    }

    private async writePositions(profile?: string, position?: UpdatePosition) {
        const data = (await browser.storage.local.get(positionKey))[positionKey];
        const positions: Record<string, UpdatePosition> = {};
        for (const [key, value] of Object.entries(data ?? {})) {
            if ((key === 'guest' || /^[a-f0-9]{64}$/.test(key)) && key !== profile && validPosition(value))
                positions[key] = value;
        }
        if (profile && position) positions[profile] = position;
        const live = Object.values(positions);
        if (!live.length) {
            if (data !== undefined) await browser.storage.local.remove(positionKey);
            return;
        }
        const when = Math.min(...live.map((p) => p.savedAt + positionLifetime));
        await browser.alarms.create(updateExpiryAlarm, { when });
        if (profile || Object.keys(data ?? {}).length !== live.length)
            await browser.storage.local.set({ [positionKey]: positions });
    }

    private async execute(request: Request) {
        const { action, salt, version } = request;
        const state = await readUpdateNotice();
        if (action === 'save') {
            if (!version || state.version !== version || state.position) return false;
        } else {
            if (!state.position || state.position.salt !== salt) return false;
            if (action === 'forget') {
                await this.writePositions(state.profile);
                return true;
            }
            if (action !== 'restore') return false;
        }
        if (await getCaptureSession()) return false;
        const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
        if (tab?.id === undefined) return false;
        const videos = (await this.registry.activeVideoElements()).filter(
            (v) => v.id === tab.id && v.subscribed && v.synced && v.loadedSubtitles
        );
        if (videos.length !== 1) return false;

        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const response = (await Promise.race([
                browser.tabs.sendMessage(
                    tab.id,
                    {
                        sender: 'savi-extension-to-video',
                        src: videos[0].src,
                        message: { command: this.command, position: state.position, deadline: Date.now() + 8000 },
                    },
                    { frameId: 0 }
                ),
                new Promise<undefined>((resolve) => {
                    timer = setTimeout(() => resolve(undefined), 10000);
                }),
            ])) as { ok?: boolean; position?: UpdatePosition } | undefined;
            if (response?.ok !== true) return false;
            if (action === 'save') {
                if (!validPosition(response.position) || state.profile !== (await updateProfile())) return false;
                const { salt, fingerprint, seconds, savedAt } = response.position;
                await this.writePositions(state.profile, { salt, fingerprint, seconds, savedAt });
            } else {
                await this.writePositions(state.profile);
            }
            return true;
        } finally {
            clearTimeout(timer);
        }
    }
}
