import { useState } from "react";
import { acceptCaptureConsent } from "../lib/captureConsent";
import { api } from "../lib/instances";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import FaultNotice from "../views/FaultNotice";

interface Props {
  /** Sign-out is the only alternative to accepting — see the note below. */
  onDecline: () => void;
}

/**
 * The one-time capture disclosure (SV-37), shown after first sign-in.
 *
 * ## Why it blocks
 *
 * Savi listens continuously. A dismissible notice would mean the app starts
 * listening to somebody who never read it, which is the thing the hard
 * constraints exist to prevent. So there are two doors: accept, or sign out.
 * There is deliberately no "not now" — the backend models no
 * capture-disabled-but-signed-in state, and offering a third option the product
 * cannot honour would be worse than offering two it can.
 *
 * ## Why the copy reads the way it does
 *
 * Every claim is one the code actually keeps (CLAUDE.md hard constraints 1, 2
 * and 5; docs/README.md on the ambient vs episode paths). Transcription is on
 * device, ambient audio is never written to disk, aggregates sync and snippets
 * are separately toggleable, and the re-listen library is the one scoped
 * exception with cloud sync off by default.
 *
 * It also avoids promising ease: the brand claim is momentum, not effortless
 * learning, so this says what Savi does with what it hears rather than what it
 * will do for you.
 */
export default function ConsentScreen({ onDecline }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaviError | null>(null);

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      await acceptCaptureConsent(api);
      // No navigation here: the gate re-renders off the consent state.
    } catch (e) {
      // Keep blocking. Letting the app open with no record on file is the one
      // outcome this screen must never produce.
      setError(
        toSaviError(e, { component: "ui.consentScreen", code: "save_failed" }),
      );
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <div
        className={
          "flex w-full max-w-lg flex-col gap-5 rounded-card border " +
          "border-border bg-surface p-6 md:p-8"
        }
      >
        <header className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-tight text-text">
            Savi learns from what you listen to
          </h1>
          <p className="text-sm text-muted">
            Before it starts, here is exactly what that means.
          </p>
        </header>

        <ul className="flex flex-col gap-3 text-sm text-muted">
          <li>
            <span className="text-text">
              It listens to your computer's audio
            </span>{" "}
            while it runs — whatever is playing, not just Savi. That is the
            point: the words you already meet become the words it helps you
            learn.
          </li>
          <li>
            <span className="text-text">
              Speech is transcribed on this device.
            </span>{" "}
            The audio never leaves it and is never written to disk. It exists in
            memory for a few seconds, long enough to read the words, and is
            gone.
          </li>
          <li>
            <span className="text-text">
              What syncs is which words you met, and when
            </span>{" "}
            — not recordings, and not a transcript of your day. Sentence
            snippets are a separate switch in Settings, off unless you turn them
            on.
          </li>
          <li>
            <span className="text-text">
              Episodes you capture yourself are the exception
            </span>
            , and the only one: those you asked Savi to keep, so you can
            re-listen to them. They stay on this device unless you switch on
            cloud sync.
          </li>
          <li>
            <span className="text-text">You can stop it at any time</span> from
            Settings, and delete your account and its data.
          </li>
        </ul>

        <p className="text-sm text-muted">
          Learning this way still takes real attention and real hours. What Savi
          removes is the friction around them — noticing the word, writing it
          down, remembering to come back to it.
        </p>

        {error !== null && (
          <div>
            <FaultNotice fault={error} />
            <p className="text-xs text-muted">
              Check your connection and try again.
            </p>
          </div>
        )}

        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <button
            type="button"
            onClick={() => void accept()}
            disabled={busy}
            className={
              "min-h-11 rounded-[10px] bg-accent px-4 py-2 text-sm " +
              "font-medium text-accent-ink transition-opacity " +
              "hover:opacity-90 disabled:opacity-60 sm:flex-1"
            }
          >
            {busy ? "Saving…" : "I understand — start listening"}
          </button>
          <button
            type="button"
            onClick={onDecline}
            disabled={busy}
            className={
              "min-h-11 rounded-[10px] border border-border px-4 py-2 " +
              "text-sm text-muted transition-colors hover:border-accent " +
              "hover:text-accent disabled:opacity-60"
            }
          >
            Not now — sign out
          </button>
        </div>
      </div>
    </div>
  );
}
