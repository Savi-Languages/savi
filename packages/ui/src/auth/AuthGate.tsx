import { useEffect, type ReactNode } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { api } from "../lib/instances";
import { useSession } from "./useSession";
import LoginForm from "./LoginForm";

interface Props {
  client: SupabaseClient;
  /** Rendered once signed in, given the session + a sign-out callback. */
  signedIn: (session: Session, signOut: () => void) => ReactNode;
}

/**
 * The shared cloud-auth gate for EVERY cloud client (web + desktop). Tracks the
 * Supabase session, mirrors its access token onto the shared `ApiClient`, shows
 * `<LoginForm>` until signed in, then renders `signedIn`. Hosts supply only what
 * to render when authed (their own views) — the gate itself is identical across
 * hosts, so the auth structure is never duplicated per platform.
 */
export default function AuthGate({ client, signedIn }: Props) {
  const { session, ready } = useSession(client);

  useEffect(() => {
    api.setToken(session?.access_token ?? "");
  }, [session]);

  if (!ready) {
    return (
      <div className="auth">
        <p className="auth-sub">Loading…</p>
      </div>
    );
  }
  if (!session) return <LoginForm client={client} />;
  return <>{signedIn(session, () => void client.auth.signOut())}</>;
}
