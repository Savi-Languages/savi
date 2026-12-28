import Icon from "../views/Icon";
import { Glyph } from "../coast/studio/Glyph";
import { useState } from "react";
import { acceptCaptureConsent } from "../lib/captureConsent";
import { api } from "../lib/instances";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import FaultNotice from "../views/FaultNotice";
import LoadingLabel from "../views/LoadingLabel";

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
        toSaviError(e, {
          component: "ui.consentScreen",
          code: "consent_unsaved",
        }),
      );
      setBusy(false);
    }
  }

  return (
    <main className="auth entry">
      <div className="consent-entry">
        <strong>
          <Glyph name="Logo" />
          soak
        </strong>
        <h1>Before you listen</h1>
        <p>Choose what happens to audio on this computer.</p>
        <dl className="consent-facts">
          <div>
            <dt>
              <Icon name="headphones" size={20} />
              Background audio
            </dt>
            <dd>
              While Soak runs, it listens to audio from all apps. It transcribes
              speech on your computer and discards the audio from memory after a
              few seconds. Background audio is never saved or uploaded.
            </dd>
          </div>
          <div>
            <dt>
              <Icon name="clock" size={20} />
              Learning history
            </dt>
            <dd>
              Soak syncs the words you encountered and when you heard them.
              Sentence snippets sync only if you turn them on in Settings.
            </dd>
          </div>
          <div>
            <dt>
              <Icon name="copies" size={20} />
              Your recordings
            </dt>
            <dd>
              Episodes you choose to capture stay on your device for replay.
              They sync only if you enable cloud audio sync.
            </dd>
          </div>
          <div>
            <dt>
              <Icon name="sliders" size={20} />
              Stay in control
            </dt>
            <dd>
              You can stop background listening in Settings at any time. You can
              also delete your account and its data.
            </dd>
          </div>
        </dl>

        {error !== null && (
          <div>
            <FaultNotice fault={error} />
            <p className="text-xs text-muted">
              Check your connection and try again.
            </p>
          </div>
        )}

        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={() => void accept()}
            disabled={busy}
            className="auth-button"
          >
            {busy ? (
              <LoadingLabel>Saving…</LoadingLabel>
            ) : (
              "Allow background listening"
            )}
          </button>
          <button
            type="button"
            onClick={onDecline}
            disabled={busy}
            className="entry-secondary"
          >
            Decline and sign out
          </button>
        </div>
      </div>
    </main>
  );
}
