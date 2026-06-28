import { useState, type FormEvent } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";

interface Props {
  client: SupabaseClient;
  /** Optional title above the form (defaults to "Savi"). */
  title?: string;
  /**
   * Called with the session once sign-in succeeds. The host decides what to do
   * with it (web → ApiClient bearer; desktop → daemon sync credential). The
   * resulting `onAuthStateChange` usually drives the view swap, so this is for
   * one-off wiring (e.g. POSTing the refresh token to the daemon).
   */
  onSignedIn?: (session: Session) => void;
}

/** Shared email/password sign-in. Self-styled via `.auth-*` in styles.css. */
export default function LoginForm({ client, title = "Savi", onSignedIn }: Props) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) {
      setError(error.message);
      setBusy(false);
      return;
    }
    if (data.session) onSignedIn?.(data.session);
    // Stay busy: the host swaps the view on the resulting auth-state change.
  }

  return (
    <div className="auth">
      <form className="auth-card" onSubmit={onSubmit}>
        <h1 className="auth-title">{title}</h1>
        <p className="auth-sub">Sign in to your account</p>
        <label className="auth-label">
          Email
          <input
            className="auth-input"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </label>
        <label className="auth-label">
          Password
          <input
            className="auth-input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {error && <p className="auth-error">{error}</p>}
        <button className="auth-button" type="submit" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}
