import { useEffect, useRef, useState } from "react";
import { offlineReview } from "../../lib/offlineReview";
import type { SessionState } from "../../lib/reviewSession";
import Icon from "../Icon";
import "./offlineReviewSet.css";

type Store = ReturnType<typeof offlineReview>;
type Ready = Awaited<ReturnType<Store["read"]>>;

export function SaveReviewSet({
  lang,
  session,
  checkOwner,
  exit,
}: {
  lang: string;
  session: SessionState;
  checkOwner: () => void;
  exit: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const [error, report] = useState("");
  if (session.offline || session.ratings.length || !globalThis.indexedDB)
    return null;
  async function save() {
    if (saving) return;
    setSaving(true);
    report("");
    try {
      checkOwner();
      const store = offlineReview(lang);
      if (await store.read()) {
        report("Open or remove your saved set in Review first.");
        return;
      }
      if (!active.current) return;
      checkOwner();
      await store.save(session, () => active.current);
      if (!active.current) return;
      checkOwner();
      exit();
    } catch {
      report("Couldn’t save this set. Check device storage and try again.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="offline-set" aria-label="Offline review">
      <button disabled={saving} onClick={() => void save()}>
        <Icon name="download" size={19} />
        {saving ? "Saving…" : "Save set for offline review"}
      </button>
      <p>
        Keep the words and meanings on this device and return to Review. Audio,
        images and online help aren’t included.
      </p>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function ReadyReviewSet({
  lang,
  start,
}: {
  lang: string;
  start: (session: SessionState) => void;
}) {
  const [ready, setReady] = useState<Ready>();
  const [error, report] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, ask] = useState(false);
  const active = useRef<Store | undefined>(undefined);
  useEffect(() => {
    let store: Store;
    try {
      if (!globalThis.indexedDB) return;
      store = offlineReview(lang);
    } catch {
      return;
    }
    active.current = store;
    void store.read().then(
      (info) => {
        if (active.current === store) setReady(info);
      },
      () => {
        if (active.current === store && navigator.onLine === false)
          report("Couldn’t read offline cards. Check device storage.");
      },
    );
    return () => {
      active.current = undefined;
    };
  }, [lang]);

  async function take(remove: boolean) {
    const store = active.current;
    if (!store || busy || !ready) return;
    setBusy(true);
    try {
      const saved = await store.take(
        ready.id,
        remove,
        () => store === active.current,
      );
      if (store !== active.current) return;
      setReady(undefined);
      report("");
      if (saved) start(saved);
    } catch {
      if (store === active.current)
        report("Couldn’t open this copy. Reopen Review to check this device.");
    } finally {
      setBusy(false);
    }
  }
  if (!ready) return error ? <p role="alert">{error}</p> : null;
  return (
    <section className="offline-set" aria-label="Saved offline review">
      <strong>
        {ready.count
          ? ready.count +
            (ready.count === 1 ? " card" : " cards") +
            " saved " +
            new Date(ready.savedAt).toLocaleDateString()
          : "These saved cards couldn’t be read."}
      </strong>
      <p>
        {confirm
          ? "Remove this offline copy? Your other cards and ratings stay safe."
          : "Open once on this device. Ratings wait for a connection to sync."}
      </p>
      <div>
        {confirm ? (
          <button disabled={busy} onClick={() => ask(false)}>
            Keep set
          </button>
        ) : (
          ready.count > 0 && (
            <button disabled={busy} onClick={() => void take(false)}>
              Start offline review
            </button>
          )
        )}
        <button
          disabled={busy}
          onClick={() => (confirm ? void take(true) : ask(true))}
        >
          {confirm ? "Confirm removal" : "Remove set"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
