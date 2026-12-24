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
// screen can know, so it says "may", and verifies nothing. Changing what this
// says means bumping CHAT_CONSENT_VERSION, so it is shown again (3 was this
// correction).

import { useState } from "react";
import { acceptChatConsent } from "../../lib/chat/chatConsent";
import { toSaviError } from "../../lib/saviError";
import type { SaviError } from "../../lib/saviError";
import { api } from "../../lib/instances";
import FaultNotice from "../FaultNotice";

export default function ChatDisclosure({ onAccepted }: { onAccepted(): void }) {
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
    <div className="mx-auto flex max-w-2xl flex-col gap-5 p-4 md:p-6">
      <div>
        <h1 className="text-xl font-medium text-text">
          Before your first scene
        </h1>
        <p className="mt-1 text-sm text-muted">
          Scene practice works differently from the rest of Savi.
        </p>
      </div>

      <section
        className={
          "flex flex-col gap-4 rounded-card border border-border bg-surface " +
          "p-4 text-sm"
        }
      >
        <div>
          <h2 className="font-medium text-text">
            Your conversations are saved in the cloud
          </h2>
          <p className="mt-1 text-muted">
            What you and the characters say is stored in your Savi account, so
            you can continue a scene on a different device. You can delete any
            scene, and deleting it removes the transcript too.
          </p>
        </div>

        <div>
          <h2 className="font-medium text-text">
            Speaking sends audio to a transcription service
          </h2>
          <p className="mt-1 text-muted">
            If you choose to speak your turn, that recording is sent to a
            speech-to-text provider and comes back as text: Groq first, then
            OpenAI if Groq cannot answer, or whichever of the two you have added
            your own key for. Savi never writes the audio anywhere; it is not
            saved by Savi.
          </p>
          <p className="mt-2 text-muted">
            Each provider handles it under its own terms, which depend on the
            account it is sent with. Groq may keep transcription audio for up to
            30 days for reliability and abuse monitoring, unless that account
            has zero data retention turned on. OpenAI says its transcription
            endpoint keeps nothing for abuse monitoring. If that is not
            acceptable to you, type instead; you always can.
          </p>
        </div>

        <div>
          <h2 className="font-medium text-text">
            This changes nothing about background listening
          </h2>
          <p className="mt-1 text-muted">
            Audio Savi picks up around you is still transcribed on this device
            and still never leaves it. That promise is unchanged. This is only
            about speech you deliberately record, in a feature whose whole point
            is speaking.
          </p>
        </div>
      </section>

      {error !== null && <FaultNotice fault={error} />}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={accept}
          disabled={busy}
          className={
            "min-h-11 rounded-[10px] bg-accent px-4 text-[15px] font-medium " +
            "text-accent-ink transition-opacity hover:opacity-90 " +
            "disabled:opacity-50"
          }
        >
          {busy ? "Saving…" : "Got it"}
        </button>
        <span className="text-xs text-muted">
          You'll only see this once, unless what it says changes.
        </span>
      </div>
    </div>
  );
}
