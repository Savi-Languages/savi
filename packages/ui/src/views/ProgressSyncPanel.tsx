import { useEffect, useState } from "react";
import {
  onProgressSync,
  pendingProgress,
  syncAccountProgress,
} from "../lib/accountProgress";
import { describeQueueDrain } from "../lib/offlineQueue";
import Icon from "./Icon";
import "../coast/account.css";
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

export function usePendingProgress() {
  const [pending, setPending] = useState<Pending | null>();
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

  return pending;
}

export default function ProgressSyncPanel({
  reconnect,
}: { reconnect?: () => void } = {}) {
  const pending = usePendingProgress();
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState("");
  const [error, setError] = useState("");
  async function sync() {
    setBusy(true);
    setError("");
    setDetails("");
    try {
      const result = await syncAccountProgress();
      if (result.expired || result.conflicts || result.waitingForServer)
        setDetails(describeQueueDrain(result));
    } catch {
      setError("Sync couldn’t finish. Check your connection or open Reading.");
    } finally {
      setBusy(false);
    }
  }

  const count =
    pending && pending.activity + pending.reading + pending.listening;
  return (
    <section className="coast-progress" aria-label="Account progress">
      <div className="coast-progress-card">
        <div role="status">
          <Icon name="cloud" />
          <span>
            <strong>
              {pending
                ? count
                  ? "Waiting to sync"
                  : "Up to date"
                : "Account progress"}
            </strong>
            <small>
              {pending
                ? count
                  ? count +
                    (count === 1
                      ? " change on this device"
                      : " changes on this device")
                  : summary(pending)
                : pending === null
                  ? "Sync status unavailable."
                  : "Checking this device…"}
            </small>
          </span>
        </div>
        <button
          type="button"
          className="coast-sheet-done"
          disabled={busy}
          onClick={reconnect ?? (() => void sync())}
        >
          <Icon name="refresh" size={17} />
          {busy ? (
            <LoadingLabel>Syncing…</LoadingLabel>
          ) : reconnect ? (
            "Reconnect to sync"
          ) : (
            "Sync now"
          )}
        </button>
      </div>
      <h3 className="coast-account-section">On this device</h3>
      <div className="account-note">
        {pending && !!count && <p>{summary(pending)}</p>}
        {!!pending?.deviceOnly && (
          <p>
            {pending.deviceOnly === 1
              ? "1 captured reading keeps its text on this device."
              : `${pending.deviceOnly} captured readings keep their text here.`}
          </p>
        )}
        <p>Saved passages and positions sync separately from captured text.</p>
        {details && <p role="status">{details}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
