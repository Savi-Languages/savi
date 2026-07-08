import { useEffect, useState } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";

/**
 * Tracks the Supabase session: restores any persisted one on mount, then
 * follows login / token-refresh / logout. `ready` stays false until the initial
 * `getSession` resolves, so callers can avoid flashing the login screen.
 */
export function useSession(client: SupabaseClient): {
  session: Session | null;
  ready: boolean;
} {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    client.auth.getSession().then(({ data }) => {
      if (!active) return;
      setSession(data.session);
      setReady(true);
    });
    const { data: sub } = client.auth.onAuthStateChange((_event, s) => {
      setSession(s);
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [client]);

  return { session, ready };
}
