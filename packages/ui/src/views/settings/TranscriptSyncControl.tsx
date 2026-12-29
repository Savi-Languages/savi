import { useState } from "react";
import { api } from "../../lib/instances";
import { syncAccountProgress } from "../../lib/accountProgress";
import {
  updateTranscriptSync,
  useTranscriptSync,
} from "../../lib/transcriptSyncSettings";
import LoadingLabel from "../LoadingLabel";
import SettingsToggle from "./SettingsToggle";

export function useTranscriptPrivacy() {
  const [savingPrivacy, setSavingPrivacy] = useState(false);
  const [privacyStatus, setPrivacyStatus] = useState("");
  const transcriptSync = useTranscriptSync();
  async function savePrivacy(enabled: boolean) {
    setSavingPrivacy(true);
    setPrivacyStatus("");
    try {
      const saved = await updateTranscriptSync(api, enabled);
      if (saved.enabled)
        void syncAccountProgress().catch(() => {
          // The preference is saved. Queued progress can sync later.
        });
      setPrivacyStatus(
        saved.enabled
          ? "Captured transcripts can sync across devices."
          : "Captured transcripts stay on this device.",
      );
    } catch {
      setPrivacyStatus(
        enabled
          ? "Sync could not be enabled. Try again when connected."
          : "Sync is off here. Your account still needs updating.",
      );
    } finally {
      setSavingPrivacy(false);
    }
  }
  return { transcriptSync, savingPrivacy, privacyStatus, savePrivacy };
}

export function TranscriptSyncControl({
  descriptionId,
  privacy: { transcriptSync, savingPrivacy, privacyStatus, savePrivacy },
}: {
  descriptionId: string;
  privacy: ReturnType<typeof useTranscriptPrivacy>;
}) {
  return (
    <SettingsToggle
      title="Sync captured transcripts"
      checked={transcriptSync.enabled}
      describedBy={descriptionId}
      disabled={savingPrivacy}
      onChange={(checked) => void savePrivacy(checked)}
      description={
        <>
          Bookmarks and positions sync automatically when signed in. Turn this
          on to also upload transcript text. Turning it off leaves existing
          cloud copies in place. Translation and study can send selected
          passages.
        </>
      }
    >
      <p role="status" className="empty:hidden text-sm text-muted">
        {savingPrivacy ? (
          <LoadingLabel>Saving…</LoadingLabel>
        ) : (
          privacyStatus ||
          (transcriptSync.pendingOptOut &&
            "Sync is off here. Your account still needs updating.")
        )}
      </p>
      {transcriptSync.pendingOptOut && !savingPrivacy && (
        <button
          type="button"
          className="settings-key-trigger justify-self-start"
          onClick={() => void savePrivacy(false)}
        >
          Retry account update
        </button>
      )}
    </SettingsToggle>
  );
}
