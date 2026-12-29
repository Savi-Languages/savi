import WelcomeIntro from "./WelcomeIntro";
import { useState } from "react";
import { Glyph } from "../coast/studio/Glyph";
import Icon from "../views/Icon";
import LoadingLabel from "../views/LoadingLabel";
import FreeStory from "./FreeStory";
import "./entry.css";

type Recovery = {
  retry: () => void;
  welcome?: boolean;
  visiting?: () => void;
  connected?: boolean;
} & (
  | { startup: string }
  | { retrying: boolean; signOut: () => void; signOutError: boolean }
);

export default function AccountRecovery(props: Recovery) {
  const [sample, preview] = useState(false);
  const [welcome, showWelcome] = useState(props.welcome ?? false);
  const startup = "startup" in props;
  const busy = !startup && props.retrying;
  if (sample) {
    return (
      <main className="auth entry">
        <FreeStory
          back={() => preview(false)}
          login={() => {
            preview(false);
            props.retry();
          }}
        />
      </main>
    );
  }
  if (startup && welcome) {
    return (
      <main className="auth entry">
        <section className="welcome">
          <WelcomeIntro />
          <button
            className="auth-button"
            onClick={() => {
              props.visiting?.();
              preview(true);
            }}
          >
            <Glyph name="Play" />
            Try a Japanese story
          </button>
          <button className="entry-secondary" onClick={props.retry}>
            {props.connected ? "Reconnect to this account" : "Retry sign-in"}
          </button>
        </section>
      </main>
    );
  }
  return (
    <main className="auth entry">
      <section
        className="auth-card entry-result"
        aria-labelledby="recovery-title"
        aria-busy={busy}
      >
        <div className="entry-symbol">
          <svg
            width="30"
            height="30"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {startup ? (
              <path
                d={
                  "M2 22l5-5M4 14l4-4 6 6-4 4zM10 " +
                  "12l2-2m0 4 2-2M14 4l6 6 2-2-6-6zM19 5l3-3"
                }
              />
            ) : (
              <path
                d={
                  "M2 2l20 20M6 6a7 7 0 0 0 3 14h9" +
                  "M10 4a7 7 0 0 1 7 6 5 5 0 0 1 5 6"
                }
              />
            )}
          </svg>
        </div>
        <h1 id="recovery-title">
          {startup ? "Soak couldn’t start" : "Let’s reconnect"}
        </h1>
        <p role="alert">
          {startup
            ? props.startup
            : "We couldn’t confirm your account settings. " +
              "Your recordings are still on this device. Sync is paused " +
              "until you reconnect."}
        </p>
        <div className="entry-actions">
          <button className="auth-button" onClick={props.retry} disabled={busy}>
            <Icon name="refresh" size={18} />
            {busy ? (
              <LoadingLabel>Retrying…</LoadingLabel>
            ) : startup ? (
              "Retry startup"
            ) : (
              "Retry sign-in"
            )}
          </button>
          <button
            className="entry-secondary"
            onClick={() => {
              props.visiting?.();
              preview(true);
            }}
          >
            <Icon name="headphones" size={18} />
            Try the free story
          </button>
          {startup ? (
            <button
              className="auth-switch"
              onClick={() => {
                props.visiting?.();
                showWelcome(true);
              }}
            >
              Back to welcome
            </button>
          ) : (
            <button className="auth-switch" onClick={props.signOut}>
              Sign out
            </button>
          )}
        </div>
        {!startup && props.signOutError && (
          <p role="alert">
            Sign out could not finish. Check your connection and try again.
          </p>
        )}
      </section>
    </main>
  );
}
