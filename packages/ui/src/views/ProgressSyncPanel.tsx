import { useEffect, useState } from "react";
import {
  onProgressSync,
  pendingProgress,
  syncAccountProgress,
} from "../lib/accountProgress";
import LoadingLabel from "./LoadingLabel";

type Pending = Awaited<ReturnType<typeof pendingProgress>>;

function summary(pending: Pending) {
  const { activity, reading, listening } = pending;
  if (!activity && !reading && !listening)
    return "No changes waiting to upload.";
  const items = [
    reading && `${reading} book${reading === 1 ? "" : "s"}`,
    listening && `${listening} playback position${listening === 1 ? "" : "s"}`,
    activity && `${activity} study event${activity === 1 ? "" : "s"}`,
  ];
  return "Waiting to sync · " + items.filter(Boolean).join(" · ");
}

export default function ProgressSyncPanel() {
  const [pending, setPending] = useState<Pending | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let revision = 0;
    const read = () => {
      const request = ++revision;
      void pendingProgress().then(
        (counts) => {
          if (request === revision) setPending(counts);
        },
        () => {
          if (request === revision) setPending(null);
        },
      );
    };
    const unsubscribe = onProgressSync(read);
    read();
    return () => {
      revision++;
      unsubscribe();
    };
  }, []);

  async function sync() {
    setBusy(true);
    setError("");
    try {
      await syncAccountProgress();
    } catch {
      setError("Sync couldn’t finish. Check your connection or open Reading.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-item" aria-label="Account progress">
      <div className="settings-toggle">
        <h2>Account progress</h2>
        <button
          type="button"
          className="settings-key-trigger"
          disabled={busy}
          onClick={() => void sync()}
        >
          {busy ? <LoadingLabel>Syncing…</LoadingLabel> : "Sync now"}
        </button>
      </div>
      <div role="status" className="text-sm text-muted">
        <p>
          {pending === undefined ? (
            <LoadingLabel>Checking this device…</LoadingLabel>
          ) : pending ? (
            summary(pending)
          ) : (
            "Sync status unavailable."
          )}
        </p>
        {!!pending?.deviceOnly && (
          <p>
            {pending.deviceOnly === 1
              ? "1 captured reading keeps its text on this device."
              : `${pending.deviceOnly} captured readings keep their text here.`}
          </p>
        )}
        {error && <p>{error}</p>}
      </div>
    </section>
  );
}
