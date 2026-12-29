import { useEffect, useState } from "react";
import { api } from "../../lib/instances";

/** The `ambient:` bundle ids the tap has actually heard, as one-tap chips.
 *
 *  Exists because the field above is otherwise unusable: a bundle id is not
 *  something anyone knows offhand ("Rosetta Stone" is `com.rosettastone.Learn`,
 *  which you'd have to run `osascript -e 'id of app "Rosetta Stone"'` to
 *  discover), and a wrong guess fails silently — the setting simply matches
 *  nothing. Reading them off real sessions makes the list self-populating. */
export function HeardApps({
  selected,
  onAdd,
}: {
  selected: string;
  onAdd(id: string): void;
}) {
  const [apps, setApps] = useState<string[]>([]);

  useEffect(() => {
    // 90 days is generous enough to catch an app used occasionally, and this
    // is the same aggregate the Stats page already loads.
    const toMs = Date.now();
    api
      .engagementStats({ fromMs: toMs - 90 * 86_400_000, toMs })
      .then((r) => {
        const seen = new Set<string>();
        for (const s of r.topSources) {
          const bundle = s.source.startsWith("ambient:")
            ? s.source.slice(8)
            : null;
          if (bundle) seen.add(bundle);
        }
        setApps([...seen].sort());
      })
      .catch(() => {
        // App suggestions are optional. Manual entry remains available.
      });
  }, []);

  // Already-listed apps drop out of the suggestions — the prefix rule means
  // `com.rosettastone` already covers `com.rosettastone.Learn`.
  const chosen = selected
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const suggestions = apps.filter(
    (a) => !chosen.some((c) => a.toLowerCase().startsWith(c)),
  );
  if (suggestions.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-muted">
        Apps Soak has heard, tap to add:
      </span>
      <div className="flex flex-wrap gap-2">
        {suggestions.map((app) => (
          <button
            key={app}
            type="button"
            onClick={() => onAdd(app)}
            className={
              "min-h-9 rounded-full border border-border px-3 text-sm " +
              "text-muted hover:border-accent hover:text-text"
            }
          >
            + {app}
          </button>
        ))}
      </div>
    </div>
  );
}
