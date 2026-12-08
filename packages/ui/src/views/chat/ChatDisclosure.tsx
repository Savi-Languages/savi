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
import PageHeader from "../PageHeader";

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
    <div className="mx-auto flex max-w-2xl flex-col gap-5 p-4 md:p-6">
      <PageHeader title="Before your first scene" onBack={onBack} />

      <section
        className={
          "grid divide-y divide-border rounded-card border border-border " +
          "bg-surface px-4 text-sm leading-relaxed [&>div]:py-4"
        }
      >
        <div>
          <h2 className="font-medium text-text">Scene transcripts</h2>
          <p className="mt-1 text-muted">
            Your conversation with the characters is stored in your Savi account
            so you can continue on another device. Deleting a scene deletes its
            transcript.
          </p>
        </div>

        <div>
          <h2 className="font-medium text-text">Typing or speaking</h2>
          <p className="mt-1 text-muted">
            You can type any turn. If you speak, Savi sends your recording to a
            speech-to-text provider and keeps only the text. Your own provider
            key takes priority. Otherwise Savi tries Groq, then OpenAI.
          </p>
        </div>

        <div>
          <h2 className="font-medium text-text">How long audio is kept</h2>
          <p className="mt-1 text-muted">
            Provider terms depend on the account used.
          </p>
          <ul className="mt-2 list-disc space-y-2 pl-5 text-muted">
            <li>
              <strong className="font-medium text-text">Groq</strong> may keep
              transcription audio for up to 30 days for reliability and abuse
              monitoring, unless the account has zero data retention enabled.
            </li>
            <li>
              <strong className="font-medium text-text">OpenAI</strong> lists no
              abuse-monitoring retention for audio transcriptions.
            </li>
          </ul>
        </div>

        <div>
          <h2 className="font-medium text-text">Background listening</h2>
          <p className="mt-1 text-muted">
            Audio captured around you is transcribed on this device and never
            leaves it.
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
          {busy ? <LoadingLabel>Saving…</LoadingLabel> : "Got it"}
        </button>
        <span className="text-xs text-muted">
          You'll only see this once, unless what it says changes.
        </span>
      </div>
    </div>
  );
}
