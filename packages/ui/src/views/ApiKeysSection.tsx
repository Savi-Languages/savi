import { useEffect } from "react";
import { api } from "../lib/instances";
import { useProviderKeys } from "../lib/useProviderKeys";
import type { SettingsResponse } from "../lib/types";
import FaultNotice from "./FaultNotice";
import { ProviderKeyForm, RemoveProviderKey } from "./ProviderKeyForm";

function masked(key: string): string {
  return key.length <= 4 ? "••••" : `••••${key.slice(-4)}`;
}

const retiredVersion = "openSubtitlesKeyMigrationVersion";
function legacyKey(settings: SettingsResponse["settings"]) {
  const row = settings.openSubtitlesApiKey;
  if (typeof row?.value !== "string" || !row.value.trim()) return null;
  const version = row.version ?? 0;
  return settings[retiredVersion]?.value === version
    ? null
    : { key: row.value.trim(), version };
}

async function retireLegacyImport() {
  const legacy = legacyKey((await api.getSettings()).settings);
  if (legacy) await api.putSetting(retiredVersion, legacy.version, Date.now());
}

export default function ApiKeysSection() {
  const { keys, error, reload } = useProviderKeys("subtitle");

  // One-time migration nicety: the key used to roam as the
  // `openSubtitlesApiKey` settings row (entered in the extension's options).
  // If no typed rows exist yet but that setting does, import it so nobody
  // retypes a key they already gave us.
  useEffect(() => {
    if (keys === null || keys.length > 0) return;
    let alive = true;
    api
      .getSettings()
      .then((res) => {
        const legacy = legacyKey(res.settings);
        if (!alive || !legacy) return;
        return api
          .addApiKey({
            provider: "opensubtitles",
            key: legacy.key,
            label: "imported from asbplayer",
          })
          .then(() => alive && reload());
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // Run once per empty-list discovery.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys === null || keys.length > 0]);

  const now = Date.now();

  return (
    <section
      className={
        "flex flex-col gap-3 rounded-card border border-border bg-surface p-4"
      }
    >
      <div>
        <h2 className="text-[15px] font-medium text-text">
          OpenSubtitles API keys
        </h2>
        <p className="text-sm text-muted">
          Downloads subtitles for show and film simulations.
        </p>
      </div>

      {error && (
        <div>
          <FaultNotice fault={error} />
          <button className="settings-key-trigger" onClick={reload}>
            Retry
          </button>
        </div>
      )}

      {keys !== null && keys.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {keys.map((key) => (
            <li
              key={key.id}
              className="flex flex-wrap items-center gap-2 text-sm"
            >
              <code className="rounded bg-surface-2 px-1.5 py-0.5 text-text">
                {masked(key.key)}
              </code>
              {key.label !== null && (
                <span className="text-muted">{key.label}</span>
              )}
              {key.exhaustedUntilMs > now && (
                <span
                  className={
                    "rounded-full bg-danger/15 px-2 py-0.5 text-xs text-danger"
                  }
                >
                  quota spent — resets{" "}
                  {new Date(key.exhaustedUntilMs).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              )}
              <RemoveProviderKey
                id={key.id}
                name={"OpenSubtitles " + masked(key.key)}
                beforeRemove={
                  keys.length === 1 ? retireLegacyImport : undefined
                }
                onRemoved={reload}
              />
            </li>
          ))}
        </ul>
      )}
      <ProviderKeyForm kind="subtitle" onSaved={reload} />
    </section>
  );
}
