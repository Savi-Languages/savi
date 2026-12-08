import LoadingLabel from "../views/LoadingLabel";
import { useId, useState, type FormEvent } from "react";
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
  const [visible, setVisible] = useState(false);
  const passwordId = useId();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const signup = mode === "signup";

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const { data, error } = signup
        ? await client.auth.signUp({ email, password })
        : await client.auth.signInWithPassword({ email, password });
      if (error) {
        setError(error.message);
        setBusy(false);
        return;
      }
      if (data.session) {
        onSignedIn?.(data.session);
        return; // stay busy; the host swaps the view on the auth-state change
      }
      if (signup) {
        setNotice("Check your email to confirm your account, then sign in.");
        setMode("signin");
        setVisible(false);
      } else {
        setError("Sign-in did not finish. Please try again.");
      }
    } catch {
      setError("Could not reach the sign-in service. Check your connection.");
    }
    setBusy(false);
  }

  function switchMode() {
    setVisible(false);
    setMode(signup ? "signin" : "signup");
    setError(null);
    setNotice(null);
  }

  return (
    <main className="auth">
      <form className="auth-card" onSubmit={onSubmit} aria-busy={busy}>
        <h1 className="auth-title">
          {signup ? `Create a ${title} account` : `Sign in to ${title}`}
        </h1>
        <label className="auth-label">
          Email
          <input
            className="auth-input"
            type="email"
            name="email"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="next"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </label>
        <div className="auth-label">
          <label htmlFor={passwordId}>Password</label>
          <div className="auth-password">
            <input
              id={passwordId}
              name="password"
              className="auth-input"
              type={visible ? "text" : "password"}
              enterKeyHint="go"
              autoCapitalize="none"
              spellCheck={false}
              autoComplete={signup ? "new-password" : "current-password"}
              minLength={signup ? 6 : undefined}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <button
              type="button"
              aria-label={visible ? "Hide password" : "Show password"}
              aria-controls={passwordId}
              onClick={() => setVisible(!visible)}
            >
              {visible ? "Hide" : "Show"}
            </button>
          </div>
        </div>
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="auth-notice" role="status">
            {notice}
          </p>
        )}
        <button className="auth-button" type="submit" disabled={busy}>
          {busy ? (
            <LoadingLabel>
              {signup ? "Creating account…" : "Signing in…"}
            </LoadingLabel>
          ) : signup ? (
            "Create account"
          ) : (
            "Sign in"
          )}
        </button>
        <button
          type="button"
          className="auth-switch"
          onClick={switchMode}
          disabled={busy}
        >
          {signup
            ? "Already have an account? Sign in"
            : "Need an account? Sign up"}
        </button>
      </form>
    </main>
  );
}
