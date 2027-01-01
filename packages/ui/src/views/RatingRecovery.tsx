import { useEffect, useState, useSyncExternalStore } from "react";
import { api, drainSoon, queue } from "../lib/instances";
import { optionalAccountSubject } from "../lib/accountSubject";
import type { ReviewRatePayload } from "../lib/types";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";
import { SheetAction } from "./SheetAction";

interface Write {
  payload: ReviewRatePayload;
  owner: string;
  scope: string;
  ts: number;
}
const listeners = new Set<() => void>();
let failed: Write[] = [];
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(next: Write[]) {
  failed = next;
  for (const listener of listeners) listener();
}
const saving = new Set<string>();
export async function storeRating(write: Write) {
  const { payload, owner, ts } = write;
  const id = payload.review.id;
  if (saving.has(id)) return;
  saving.add(id);
  try {
    await queue.enqueue("review", payload, {
      owner,
      scope: write.scope,
      id,
      ts,
    });
  } catch {
    if (!failed.includes(write)) publish([...failed, write]);
    return;
  } finally {
    saving.delete(id);
  }
  if (failed.includes(write)) publish(failed.filter((w) => w !== write));
  drainSoon();
}
export default function RatingRecovery({ end }: { end(): void }) {
  const owner = optionalAccountSubject(api.token);
  const item = useSyncExternalStore(subscribe, () => failed).find(
    (w) => w.owner === owner && w.scope === queue.currentScope(),
  );
  const [later, defer] = useState<Write>();
  const [busy, lock] = useState(false);
  const [message, report] = useState("");
  useEffect(() => {
    report("");
    if (!item) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [item]);
  if (!item) return null;
  if (later === item)
    return (
      <button className="reading-error" onClick={() => defer(undefined)}>
        Unsaved rating · Retry
      </button>
    );
  const discard = () => {
    publish(failed.filter((w) => w !== item));
    end();
  };
  const retry = async () => {
    if (
      busy ||
      item.owner !== optionalAccountSubject(api.token) ||
      item.scope !== queue.currentScope()
    )
      return;
    lock(true);
    await storeRating(item);
    if (failed.includes(item))
      report("Still unable to save. Check device storage.");
    lock(false);
  };
  return (
    <ReadingDialog
      title="Keep your place"
      dismissOnBackdrop={false}
      footer={
        <button
          className="coast-sheet-done"
          disabled={busy}
          onClick={() => defer(item)}
        >
          <Icon name="forward" /> Continue review
        </button>
      }
      onClose={() => {
        if (!busy) defer(item);
      }}
    >
      <p className="coast-rating-warning" role="alert">
        <Icon name="warning" />
        {message || "Rating unsaved. You can retry while this page is open."}
      </p>
      <SheetAction
        icon="refresh"
        disabled={busy}
        onClick={retry}
        detail={item.payload.review.lemma}
      >
        Retry rating
      </SheetAction>
      <SheetAction
        icon="forward"
        disabled={busy}
        onClick={() => publish(failed.filter((w) => w !== item))}
        detail="Discard this rating only"
      >
        Continue without saving
      </SheetAction>
      <SheetAction
        icon="x"
        disabled={busy}
        onClick={discard}
        detail="Discard this rating and keep saved progress"
      >
        End session
      </SheetAction>
    </ReadingDialog>
  );
}
