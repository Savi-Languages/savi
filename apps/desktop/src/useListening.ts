import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

// A previous account's shutdown must complete before a new session
// restores its device preference, even through a quick remount.
let pending = Promise.resolve();
function apply(enabled: boolean) {
  const request = pending.then(() =>
    invoke<void>("set_background_listening", { enabled }),
  );
  pending = request.catch(() => {});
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
    let restore = false;
    try {
      restore = localStorage.getItem(key) === "yes";
    } catch {
      // Without a readable preference, never start listening.
    }
    void apply(restore)
      .then(
        () => {
          if (active) setEnabled(restore);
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
      await apply(next);
      setEnabled(next);
      try {
        localStorage.setItem(key, next ? "yes" : "no");
      } catch {
        setError("Changed for this session only. Check again after restart.");
      }
    } catch {
      setError("Couldn’t change listening. Quit Soak to stop all capture.");
    } finally {
      setBusy(false);
    }
  }
  return { enabled, busy, error, change };
}
