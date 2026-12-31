import { TitleAndDescription } from "./TitleAndDescription";
import { useEffect, useState } from "react";
import {
  onProgressSync,
  pendingProgress,
  syncAccountProgress,
} from "../lib/accountProgress";
import { describeQueueDrain } from "../lib/offlineQueue";
import { readingAccountScope } from "../lib/readingRepository";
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

function progressScope() {
  try {
    return readingAccountScope();
  } catch {
    return null;
  }
}

export function usePendingProgress(enabled = true, refreshKey = "") {
  const scope = progressScope();
  const [snapshot, setSnapshot] = useState<{
    scope: string;
    pending: Pending | null;
  }>();
  useEffect(() => {
    if (!enabled || !scope) return;
    let revision = 0;
    const read = () => {
      if (progressScope() !== scope) return;
      const request = ++revision;
      void pendingProgress().then(
        (pending) => {
          if (request === revision && progressScope() === scope)
            setSnapshot({ scope, pending });
        },
        () => {
          if (request === revision && progressScope() === scope)
            setSnapshot({ scope, pending: null });
        },
      );
    };
    const unsubscribe = onProgressSync(read);
    read();
    return () => {
      revision++;
      unsubscribe();
    };
  }, [enabled, refreshKey, scope]);

  if (!enabled) return undefined;
  if (!scope) return null;
  return snapshot?.scope === scope ? snapshot.pending : undefined;
}

export default function ProgressSyncPanel(props: { reconnect?: () => void }) {
  return <ScopedProgressSyncPanel key={progressScope()} {...props} />;
}

function ScopedProgressSyncPanel({ reconnect }: { reconnect?: () => void }) {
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
      if (
        result.expired ||
        result.conflicts ||
        result.gradeConflicts ||
        result.waitingForServer
      )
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
          <TitleAndDescription
            title={
              pending
                ? count
                  ? "Waiting to sync"
                  : "Up to date"
                : "Account progress"
            }
            description={
              pending
                ? count
                  ? count +
                    (count === 1
                      ? " change on this device"
                      : " changes on this device")
                  : summary(pending)
                : pending === null
                  ? "Sync status unavailable."
                  : "Checking this device…"
            }
          />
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
