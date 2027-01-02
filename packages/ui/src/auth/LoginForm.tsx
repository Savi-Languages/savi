import EntryFrame, { useEntryBack } from "./EntryFrame";
import WelcomeIntro from "./WelcomeIntro";
import "../lib/appearance";
import { Glyph } from "../coast/studio/Glyph";
import FreeStory from "./FreeStory";
import LoadingLabel from "../views/LoadingLabel";
import { useId, useState, type FormEvent } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";

type Mode = "signin" | "signup";

interface Props {
  client: {
    auth: Pick<SupabaseClient["auth"], "signUp" | "signInWithPassword">;
  };
  /** Optional title above the form (defaults to "Soak"). */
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
 */
export default function LoginForm({
  client,
  title = "Soak",
  onSignedIn,
}: Props) {
  const [step, setStep] = useState<"welcome" | "form" | "story">("welcome");
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const passwordId = useId();
  const [error, setError] = useState<string | null>(null);
  const [verify, setVerify] = useState(false);
  const [busy, setBusy] = useState(false);

  const signup = mode === "signup";

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setVerify(false);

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
        setVerify(true);
        setPassword("");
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
    setPassword("");
    setVisible(false);
    setMode(signup ? "signin" : "signup");
    setError(null);
    setVerify(false);
  }

  function openForm(next: Mode) {
    setMode(next);
    setStep("form");
    setPassword("");
    setVisible(false);
    setError(null);
    setVerify(false);
  }
  function welcome() {
    if (busy) return;
    setStep("welcome");
    setPassword("");
    setVisible(false);
    setError(null);
  }
  useEntryBack(
    verify
      ? () => openForm("signin")
      : step !== "welcome"
        ? welcome
        : undefined,
  );
  if (verify)
    return (
      <EntryFrame>
        <section className="auth-card entry-result" role="status">
          <div className="entry-symbol">
            <svg
              width="30"
              height="30"
              aria-hidden="true"
              viewBox="0 0 24 24"
              stroke="currentColor"
              fill="none"
              strokeWidth="1.8"
            >
              <rect x="2" y="4" width="20" height="16" rx="3" />
              <path d="m3 6 9 7 9-7" />
            </svg>
          </div>
          <h1>Check your email</h1>
          <p>
            Open the link we sent to <bdi>{email}</bdi> to confirm your email.
            Then sign in to {title}.
          </p>
          <div className="entry-actions">
            <button className="auth-button" onClick={() => openForm("signin")}>
              Return to sign in
            </button>
            <button
              className="auth-switch"
              onClick={() => {
                setEmail("");
                openForm("signup");
              }}
            >
              Use another email
            </button>
          </div>
          <small>Check your spam folder if the email hasn’t arrived.</small>
        </section>
      </EntryFrame>
    );
  if (step === "welcome")
    return (
      <main className="auth entry">
        <section className="welcome">
          <WelcomeIntro />
          <button className="auth-button" onClick={() => setStep("story")}>
            <Glyph name="Play" /> Try a Japanese story
          </button>
          <button
            className="entry-secondary"
            onClick={() => openForm("signin")}
          >
            Sign in
          </button>
          <button className="auth-switch" onClick={() => openForm("signup")}>
            Create an account
          </button>
        </section>
      </main>
    );
  if (step === "story")
    return (
      <main className="auth entry">
        <FreeStory back={welcome} login={() => openForm("signin")} />
      </main>
    );
  return (
    <EntryFrame back={welcome} busy={busy}>
      <form className="auth-card" onSubmit={onSubmit} aria-busy={busy}>
        <h1 className="auth-title" key={mode}>
          {signup ? "Create account" : "Sign in"}
        </h1>
        <p>
          {signup
            ? "Keep your stories and saved words together."
            : "Pick up where you left off in " + title + "."}
        </p>
        <label className="auth-label">
          Email
          <input
            className="auth-input"
            type="email"
            name="email"
            placeholder="you@example.com"
            readOnly={busy}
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
              readOnly={busy}
              placeholder={signup ? "At least 6 characters" : "Enter password"}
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
              disabled={busy}
              aria-controls={passwordId}
              aria-pressed={visible}
              onClick={() => setVisible(!visible)}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth="1.8"
                fill="none"
                aria-hidden="true"
              >
                <path d="M2 12Q12 -4 22 12Q12 28 2 12Z" />
                <circle cx="12" cy="12" r="3" />
                {visible && <path d="M3 3l18 18" />}
              </svg>
            </button>
          </div>
        </div>
        {error && (
          <p className="auth-error" role="alert">
            {error}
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
          {signup ? "Already registered? Sign in" : "Create an account"}
        </button>
        <button
          type="button"
          disabled={busy}
          className="entry-sample"
          onClick={() => {
            setStep("story");
            setPassword("");
            setVisible(false);
          }}
        >
          <Glyph name="Play" /> Try the free story
        </button>
      </form>
    </EntryFrame>
  );
}
