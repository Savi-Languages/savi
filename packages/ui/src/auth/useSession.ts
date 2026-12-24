import { useEffect, useState } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";

/**
 * Tracks the Supabase session: restores any persisted one on mount, then
 * follows login / token-refresh / logout. `ready` stays false until the initial
 * restore or a newer auth event settles, avoiding a flash of the login screen.
 */
export function useSession(client: SupabaseClient): {
  session: Session | null;
  ready: boolean;
  error: string | null;
  retry(): void;
} {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    let receivedEvent = false;
    setError(null);
    client.auth
      .getSession()
      .then(({ data, error: restoreError }) => {
        if (!active || receivedEvent) return;
        if (restoreError) throw restoreError;
        setSession(data.session);
        setReady(true);
      })
      .catch(() => {
        if (active && !receivedEvent) {
          setError("Your saved sign-in could not be restored. Please retry.");
          setReady(true);
        }
      });
    const { data: sub } = client.auth.onAuthStateChange((_event, s) => {
      if (!active) return;
      receivedEvent = true;
      setSession(s);
      setError(null);
      setReady(true);
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [client, attempt]);

  return {
    session,
    ready,
    error,
    retry: () => {
      setReady(false);
      setAttempt((n) => n + 1);
    },
  };
}
