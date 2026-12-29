import { SettingsProvider } from '@/lib/settings';
import { daemonCredentials } from '../account';
import { clearCaptureSession, getCaptureSession } from '../capture/capture-session';
import { finishCapture, normalizedBaseUrl } from '../capture/daemon-client';

/** Finish the in-flight capture when its tab closes (wired to tabs.onRemoved
 *  in the background entrypoint). Best-effort: on any failure the daemon
 *  keeps the session resumable on disk. */
export const finishCaptureForClosedTab = async (tabId: number, settings: SettingsProvider): Promise<void> => {
    const session = await getCaptureSession();

    if (session === undefined || session.tabId !== tabId) {
        return;
    }

    if (!(await clearCaptureSession(session))) return;
    const { saviDaemonUrl, saviDaemonToken } = await settings.get(['saviDaemonUrl', 'saviDaemonToken']);
    const { bearer, accountJwt } = await daemonCredentials(saviDaemonToken);

    if (!saviDaemonUrl.trim() || !bearer) {
        return;
    }

    try {
        await finishCapture(
            { baseUrl: normalizedBaseUrl(saviDaemonUrl), token: bearer, accountJwt },
            session.captureId
        );
    } catch (e) {
        console.warn('savi: finishing capture for closed tab failed', e);
    }
};
