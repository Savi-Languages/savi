import { useEffect, useState } from "react";
import { accountSubject } from "../../lib/accountSubject";
import { api, queue } from "../../lib/instances";
import { syncAccountProgress } from "../../lib/accountProgress";

export function useLegacyActivityRecovery() {
  const [retained, setRetained] = useState(0);
  const [recoverable, setRecoverable] = useState(0);
  const [recovering, setRecovering] = useState(false);
  const [recoveryOwner] = useState(() => {
    try {
      return accountSubject(api.token);
    } catch {
      return "";
    }
  });
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => {
    void queue.retainedCount().then(setRetained);
    void queue.recoverableCount().then(setRecoverable);
  }, []);

  function confirmRecovery() {
    setRecovering(true);

    void queue
      .recoverLegacy(recoveryOwner)
      .then(async (count) => {
        setRetained(await queue.retainedCount());
        setRecoverable(await queue.recoverableCount());
        setStatus(`Recovered ${count} events for this account.`);
        void syncAccountProgress().catch(() => {
          // Recovered events remain queued for the next sync.
        });
      })
      .catch((e) =>
        setStatus(
          e instanceof Error
            ? e.message
            : "Recovery failed. Your activity is still stored.",
        ),
      )
      .finally(() => setRecovering(false));
  }

  return { retained, recoverable, recovering, status, confirmRecovery };
}
