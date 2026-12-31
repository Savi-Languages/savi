import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, drive } from "../lib/instances";
import type { ImmersionInbox, InboxItem } from "../lib/immersionInbox";
import type { RemoteInboxItem } from "../lib/inboxMetadata";
import {
  InboxSync,
  PendingUploads,
  type Destination,
  type InboxConnection,
} from "../lib/inboxSync";

export function useInboxDrive(store: ImmersionInbox, reload: () => void) {
  const sync = useMemo(
    () => new InboxSync(store, drive, () => api.getDriveStatus()),
    [store],
  );
  const [connection, connect] = useState<InboxConnection>();
  const [target, preview] = useState<Destination>();
  const [remote, list] = useState<RemoteInboxItem[]>([]);
  const [message, report] = useState("");
  const [working, setWorking] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const running = useRef(false);
  const action = useCallback(
    async (operation: () => Promise<void>) => {
      if (running.current) return;
      running.current = true;
      setWorking(true);
      report("");
      try {
        await operation();
      } catch (error) {
        if (error instanceof PendingUploads) {
          list(error.items);
          report(error.message);
          return;
        }
        list([]);
        report(
          "Could not sync. Check the Drive account in Settings and retry.",
        );
      } finally {
        running.current = false;
        setWorking(false);
        reload();
      }
    },
    [reload],
  );
  const refresh = useCallback(async () => {
    if (navigator.onLine) list(await sync.refresh());
  }, [sync]);

  useEffect(() => {
    let active = true;
    const resume = () => {
      const online = navigator.onLine;
      setOnline(online);
      if (!online) list([]);
      void sync.connection().then(
        (saved) => {
          if (!active) return;
          connect(saved);
          if (saved && online) void action(refresh);
        },
        () => {
          // A local-only inbox can still open if settings are unavailable.
        },
      );
    };
    resume();
    window.addEventListener("online", resume);
    window.addEventListener("offline", resume);
    return () => {
      active = false;
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", resume);
    };
  }, [sync, action, refresh]);

  return {
    sync,
    online,
    working,
    remote,
    connection,
    target,
    message,
    retry: () => action(refresh),
    check: () => action(async () => preview(await sync.destination())),
    cancel: () => preview(undefined),
    enable: () =>
      action(async () => {
        if (!target) return;
        connect(await sync.enable(target));
        preview(undefined);
        await refresh();
      }),
    disable: () =>
      action(async () => {
        await sync.disable();
        connect(undefined);
        list([]);
      }),
    queue: (id: string, cancel: boolean) =>
      action(async () => {
        if (!connection) return;
        await sync.queue(id, cancel, connection.id);
        if (!cancel) await refresh();
      }),
  };
}

type Controls = ReturnType<typeof useInboxDrive>;

export function InboxDrive({
  controls: c,
  disabled,
  item,
}: {
  controls: Controls;
  disabled: boolean;
  item?: InboxItem;
}) {
  const busy = disabled || c.working;
  const state =
    item && c.connection && item.transfer?.connection === c.connection.id
      ? item.transfer.state
      : undefined;
  return (
    <div className="coast-inbox-sync">
      {!c.connection ? (
        c.target ? (
          <>
            <p>
              Show inbox items from {c.target.email} on this device? This checks
              Google Drive when the inbox opens or reconnects. Files download
              when you open them. You choose each upload separately.
            </p>
            <button disabled={busy || !c.online} onClick={c.enable}>
              Enable inbox sync
            </button>
            <button disabled={busy} onClick={c.cancel}>
              Cancel
            </button>
          </>
        ) : (
          <button disabled={busy || !c.online} onClick={c.check}>
            {c.online ? "Set up inbox sync" : "Go online to set up sync"}
          </button>
        )
      ) : (
        <>
          <small>Google Drive · {c.connection.email}</small>
          {item && !state && (
            <>
              <p>
                Sync the entire original {item.kind.toLowerCase()} (
                {item.size.toLocaleString()} bytes), its filename and saved time
                to My Drive? Other devices on this account can open it. This
                does not import or transcribe it.
              </p>
              <button disabled={busy} onClick={() => c.queue(item.id, false)}>
                {c.online ? "Upload this item" : "Upload when online"}
              </button>
            </>
          )}
          {item && state === "queued" && (
            <>
              <p>Waiting to sync. Reopen the inbox online to retry.</p>
              <button disabled={busy} onClick={() => c.queue(item.id, true)}>
                Cancel upload
              </button>
            </>
          )}
          {state === "synced" && (
            <p>Saved to Drive. Removing the local copy keeps the Drive file.</p>
          )}
          {(!item || state === "queued") && (
            <button disabled={busy || !c.online} onClick={c.retry}>
              {c.online ? "Refresh inbox" : "Waiting for connection"}
            </button>
          )}
          {!item && (
            <button disabled={busy} onClick={c.disable}>
              Turn off sync and cancel queued uploads
            </button>
          )}
        </>
      )}
      {c.working && <small role="status">Checking inbox…</small>}
      {c.message && <p role="alert">{c.message}</p>}
    </div>
  );
}
