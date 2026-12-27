import LoadingLabel from "../LoadingLabel";
// Shown once, before the first scene (SV-10).
//
// Scene practice does two things the rest of Savi deliberately does not: it
// stores the text of a conversation in the cloud, and it sends recorded speech
// to a third party to be transcribed. Both are worth doing and both are worth
// saying out loud first, in the same plain register as the capture disclosure.
//
// The wording avoids the trap of reassurance-by-omission. It names the second
// party, says what is kept, and says what is not. It used to say the audio was
// "discarded as soon as the words come back", which was true of Savi and not
// promised by every provider. Retention is stated PER ENDPOINT, from each
// provider's own data-controls page: OpenAI lists no abuse-monitoring or
// application-state retention for `/v1/audio/transcriptions`, while Groq's
// audio endpoints may keep inputs up to 30 days for reliability and abuse
// monitoring unless the account has zero data retention. Which settings a
// given account has (a learner's own key included) is not something this
// screen can know, so it says "may". Bump CHAT_CONSENT_VERSION when the
// disclosed data use changes, as it did for the version 3 correction.

import { useState } from "react";
import { acceptChatConsent } from "../../lib/chat/chatConsent";
import { toSaviError } from "../../lib/saviError";
import type { SaviError } from "../../lib/saviError";
import { api } from "../../lib/instances";
import FaultNotice from "../FaultNotice";
import Icon from "../Icon";
import "../../coast/practice.css";

export default function ChatDisclosure({
  onAccepted,
  onBack,
}: {
  onAccepted(): void;
  onBack(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaviError | null>(null);

  const accept = () => {
    setBusy(true);
    setError(null);
    acceptChatConsent(api)
      .then(onAccepted)
      .catch((e) =>
        setError(
          toSaviError(e, {
            component: "ui.chatDisclosure",
            code: "save_failed",
          }),
        ),
      )
      .finally(() => setBusy(false));
  };

  return (
    <div className="coast-practice scene-setup">
      <button className="scene-back" aria-label="Back" onClick={onBack}>
        <Icon name="back" />
      </button>
      <h1>Before your first scene</h1>
      <section className="scene-consent">
        <div>
          <span>
            <Icon name="speech" size={18} />
          </span>
          <h2>Scene transcripts</h2>
          <p className="mt-1 text-muted">
            Scene transcripts are stored in your Soak account so you can resume
            on another device. Delete a scene to remove its transcript.
          </p>
        </div>

        <div>
          <span>
            <Icon name="waveform" size={18} />
          </span>
          <h2>Speech is optional</h2>
          <p className="mt-1 text-muted">
            You can type any turn. If you speak, Soak sends the audio to a
            speech-to-text provider and keeps only the text. Your own provider
            key takes priority, followed by Groq and OpenAI. Retention settings
            depend on the account.
          </p>
        </div>

        <div>
          <span>
            <Icon name="privacy" size={18} />
          </span>
          <h2>Provider retention</h2>
          <p className="mt-1 text-muted">
            Audio retention depends on the account used.
          </p>
          <details>
            <summary>Review provider terms</summary>
            <ul className="mt-2 list-disc space-y-2 pl-5 text-muted">
              <li>
                <strong className="font-medium text-text">Groq</strong> may keep
                transcription audio for up to 30 days for reliability and abuse
                monitoring, unless the account has zero data retention enabled.
              </li>
              <li>
                <strong className="font-medium text-text">OpenAI</strong> lists
                no abuse-monitoring retention for audio transcriptions.
              </li>
            </ul>
          </details>
        </div>

        <div>
          <span>
            <Icon name="headphones" size={18} />
          </span>
          <h2>Background listening</h2>
          <p className="mt-1 text-muted">
            Background audio is transcribed on this device and never leaves it.
          </p>
        </div>
      </section>

      <aside className="scene-privacy-note">
        <Icon name="privacy" size={18} />
        <span>
          You’ll only see this once. Review the provider terms before speaking.
        </span>
      </aside>
      {error !== null && <FaultNotice fault={error} />}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={accept}
          disabled={busy}
          className="practice-primary"
        >
          {busy ? (
            <LoadingLabel>Saving…</LoadingLabel>
          ) : (
            <>
              <Icon name="check" size={18} /> Got it
            </>
          )}
        </button>
      </div>
    </div>
  );
}
