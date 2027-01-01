import { useEffect, useState } from "react";
import { applyListening, speechModel } from "./listeningDevice";

// A previous account's shutdown must complete before a new session
// restores its device preference, even through a quick remount.
let pending = Promise.resolve();
function apply(enabled: boolean, restore?: string) {
  const request = pending.then(() => applyListening(enabled, restore));
  pending = request.then(
    () => undefined,
    () => undefined,
  );
  return request;
}

export function useListening(owner: string) {
  const key = "soak.background." + owner;
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError("");
    let restore = "no";
    try {
      restore = localStorage.getItem(key) ?? "no";
    } catch {
      // Without a readable preference, never start listening.
    }
    void apply(restore === "yes" || restore.startsWith("managed:"), restore)
      .then(
        (choice) => {
          if (active) setEnabled(choice !== "no");
        },
        () => {
          if (active)
            setError("Cannot confirm listening status. Quit Soak to stop.");
        },
      )
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
      void apply(false).catch(() => {});
    };
  }, [key]);

  async function change(next: boolean) {
    setBusy(true);
    setError("");
    try {
      const choice = await apply(next);
      setEnabled(next);
      try {
        localStorage.setItem(key, choice);
      } catch {
        setError("Changed for this session only. Check again after restart.");
      }
    } catch {
      setError("Couldn’t change listening. Quit Soak to stop all capture.");
    } finally {
      setBusy(false);
    }
  }
  return { enabled, busy, error, change, model: speechModel };
}
