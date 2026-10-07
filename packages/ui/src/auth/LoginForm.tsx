import { useState, type FormEvent } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";

type Mode = "signin" | "signup";

interface Props {
  client: SupabaseClient;
  /** Optional title above the form (defaults to "Savi"). */
  title?: string;
  /**
   * Called with the session once sign-in (or a confirmation-free sign-up)
   * succeeds. The host decides what to do with it; the resulting
   * `onAuthStateChange` usually drives the view swap, so this is for one-off
   * wiring.
   */
  onSignedIn?: (session: Session) => void;
}

/** Shared email/password auth: sign in or create an account (mode toggle).
 *  Self-styled via `.auth-*` in styles.css. */
export default function LoginForm({
  client,
  title = "Savi",
  onSignedIn,
}: Props) {
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const signup = mode === "signup";

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);

    if (signup) {
      const { data, error } = await client.auth.signUp({ email, password });
      if (error) {
        setError(error.message);
        setBusy(false);
        return;
      }
      if (data.session) {
        // Email confirmation is off → signed in immediately.
        onSignedIn?.(data.session);
        return; // stay busy; the host swaps the view on the auth-state change
      }
      // Confirmation on → no session yet. (Supabase returns this shape for an
      // already-registered email too, by design, to avoid email enumeration.)
      setNotice("Account created. Check your email to confirm, then sign in.");
      setMode("signin");
      setBusy(false);
      return;
    }

    const { data, error } = await client.auth.signInWithPassword({
      email,
      password,
    });
    if (error) {
      setError(error.message);
      setBusy(false);
      return;
    }
    if (data.session) onSignedIn?.(data.session);
    // Stay busy: the host swaps the view on the resulting auth-state change.
  }

  function switchMode() {
    setMode(signup ? "signin" : "signup");
    setError(null);
    setNotice(null);
  }

  return (
    <div className="auth">
      <form className="auth-card" onSubmit={onSubmit}>
        <h1 className="auth-title">{title}</h1>
        <p className="auth-sub">
          {signup ? "Create your account" : "Sign in to your account"}
        </p>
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
            autoComplete={signup ? "new-password" : "current-password"}
            minLength={signup ? 6 : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {error && <p className="auth-error">{error}</p>}
        {notice && <p className="auth-notice">{notice}</p>}
        <button className="auth-button" type="submit" disabled={busy}>
          {busy
            ? signup
              ? "Creating account…"
              : "Signing in…"
            : signup
              ? "Create account"
              : "Sign in"}
        </button>
        <button type="button" className="auth-switch" onClick={switchMode}>
          {signup
            ? "Already have an account? Sign in"
            : "Need an account? Sign up"}
        </button>
      </form>
    </div>
  );
}
