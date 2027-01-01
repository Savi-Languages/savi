import type { Command, Message } from '@/lib';
import type TabRegistry from '@/services/tab-registry';
import { getCaptureSession } from '@/savi/capture/capture-session';
import { validPoint, type SavedPoint } from '@/savi/watch-review/saved-examples';

interface Request extends Message {
    mediaId?: string;
    point: SavedPoint;
}

export default class OpenSavedHandler {
    readonly sender = 'savi-stats';
    readonly command = 'savi-open-saved';

    constructor(private readonly registry: Pick<TabRegistry, 'activeVideoElements'>) {}

    handle(command: Command<Message>, sender: Browser.runtime.MessageSender, respond: (response?: any) => void) {
        const popup = sender.url === browser.runtime.getURL('/statistics-ui.html');
        if (
            sender.id !== browser.runtime.id ||
            (!popup &&
                sender.url !== browser.runtime.getURL('/sidepanel.html') &&
                sender.url !== browser.runtime.getURL('/popup-ui.html'))
        ) {
            respond({ ok: false });
            return false;
        }
        this.seek(command.message as Request, popup)
            .then((ok) => respond({ ok }))
            .catch(() => respond({ ok: false }));
        return true;
    }

    private async seek({ mediaId, point }: Request, popup: boolean) {
        if (!validPoint(point) || (popup && !mediaId) || (await getCaptureSession())) return false;
        const deadline = Date.now() + 8000;
        // The separate stats window is itself the current window. Its selected
        // source must identify a single synced video in the browser.
        const targets = (await this.registry.activeVideoElements()).filter(
            (v) =>
                v.subscribed && v.synced && v.loadedSubtitles && v.src && (mediaId === undefined || v.src === mediaId)
        );
        const active = await browser.tabs.query(popup ? { active: true } : { active: true, currentWindow: true });
        const matches = targets.filter((v) => active.some((tab) => tab.id === v.id));
        if (matches.length !== 1 || Date.now() >= deadline) return false;
        const { id, src } = matches[0];
        const { start, end, salt, fingerprint } = point;
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            const response = await Promise.race([
                browser.tabs.sendMessage(
                    id,
                    {
                        sender: 'savi-extension-to-video',
                        src,
                        message: { command: this.command, point: { start, end, salt, fingerprint }, deadline },
                    },
                    { frameId: 0 }
                ),
                new Promise<undefined>((resolve) => {
                    timeout = setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now()));
                }),
            ]);
            return response?.ok === true;
        } finally {
            clearTimeout(timeout);
        }
    }
}
