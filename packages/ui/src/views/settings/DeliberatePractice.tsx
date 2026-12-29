import { api } from "../../lib/instances";
import BackgroundListening, {
  type ListeningControl,
} from "../BackgroundListening";
import { HeardApps } from "./HeardApps";

function saveApps(apps: string) {
  void api
    .putSetting("engagement.deliberateApps", apps, Date.now())
    .catch(() => {
      // Keep the editable value so a later blur can retry the write.
    });
}

export function DeliberatePractice({
  control,
  deliberateApps,
  setDeliberateApps,
}: {
  control?: ListeningControl;
  deliberateApps: string;
  setDeliberateApps: (apps: string) => void;
}) {
  return (
    <BackgroundListening
      control={control}
      count={deliberateApps.split(",").filter((v) => v.trim()).length}
    >
      <section className="settings-item">
        <label htmlFor="savi-deliberate-apps" className="text-sm font-medium">
          Apps that count as deliberate practice
        </label>
        <input
          id="savi-deliberate-apps"
          type="text"
          value={deliberateApps}
          placeholder="com.rosettastone"
          onChange={(e) => setDeliberateApps(e.target.value)}
          // Written on blur, not per keystroke: this is a last-write-wins
          // roaming setting, and a PUT per character would race itself.
          onBlur={() => saveApps(deliberateApps.trim())}
          className={
            "min-h-11 w-full rounded-[10px] border border-border " +
            "bg-surface-2 px-3 text-text"
          }
        />
        <p className="text-sm text-muted">
          Enter app IDs separated by commas. Matching prefixes count toward
          focused practice, including past sessions.
        </p>
        {/* Suggest the app IDs already present in listening history. */}
        <HeardApps
          selected={deliberateApps}
          onAdd={(id) => {
            const next = [
              ...deliberateApps
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
              id,
            ].join(", ");
            setDeliberateApps(next);
            saveApps(next);
          }}
        />
      </section>
    </BackgroundListening>
  );
}
