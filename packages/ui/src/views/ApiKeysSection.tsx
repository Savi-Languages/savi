// OpenSubtitles API keys (SV-30) — the user's own third-party credentials,
// managed here and consumed by the show-selector's subtitle fetches (and the
// extension's subtitle fallback, which reads them from the same cloud rows).
// Multiple keys exist for quota rotation: free OpenSubtitles accounts allow
// roughly 20 subtitle downloads a day, and one season can eat that.

import { useEffect, useState } from "react";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import { api } from "../lib/instances";
import type { UserApiKey } from "../lib/types";
import FaultNotice from "./FaultNotice";

function masked(key: string): string {
  return key.length <= 4 ? "••••" : `••••${key.slice(-4)}`;
}

export default function ApiKeysSection() {
  const [keys, setKeys] = useState<UserApiKey[] | null>(null);
  const [error, setError] = useState<SaviError | null>(null);
  const [newKey, setNewKey] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [adding, setAdding] = useState(false);

  const load = () => {
    api
      .listApiKeys("opensubtitles")
      .then((res) => setKeys(res.keys))
      .catch((e) =>
        setError(
          toSaviError(e, {
            component: "ui.apiKeysSection",
            code: "save_failed",
          }),
        ),
      );
  };
  useEffect(load, []);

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
        const legacy = res.settings["openSubtitlesApiKey"]?.value;
        if (!alive || typeof legacy !== "string" || legacy.trim() === "")
          return;
        return api
          .addApiKey({
            provider: "opensubtitles",
            key: legacy.trim(),
            label: "imported from asbplayer",
          })
          .then(() => alive && load());
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per
    // empty-list discovery
  }, [keys === null || keys.length > 0]);

  const add = () => {
    const key = newKey.trim();
    if (key === "" || adding) return;
    setAdding(true);
    setError(null);
    api
      .addApiKey({
        provider: "opensubtitles",
        key,
        label: newLabel.trim() === "" ? undefined : newLabel.trim(),
      })
      .then(() => {
        setNewKey("");
        setNewLabel("");
        load();
      })
      .catch((e) =>
        setError(
          toSaviError(e, {
            component: "ui.apiKeysSection",
            code: "save_failed",
          }),
        ),
      )
      .finally(() => setAdding(false));
  };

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
          Used by the show selector to fetch subtitles for simulations. Free
          keys allow ~20 downloads a day; add several to rotate past the quota.
          Get one free at opensubtitles.com → API consumers.
        </p>
      </div>

      {error !== null && <FaultNotice fault={error} />}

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
              <DeleteKeyButton id={key.id} onDeleted={load} />
            </li>
          ))}
        </ul>
      )}
      {keys !== null && keys.length === 0 && (
        <p className="text-sm text-muted">No keys yet.</p>
      )}

      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          value={newKey}
          onChange={(e) => setNewKey(e.target.value)}
          placeholder="API key"
          className={
            "min-w-0 flex-1 rounded-md border border-border bg-bg px-3 " +
            "py-1.5 text-sm text-text"
          }
        />
        <input
          value={newLabel}
          onChange={(e) => setNewLabel(e.target.value)}
          placeholder="label (optional)"
          className={
            "w-36 rounded-md border border-border bg-bg px-3 py-1.5 text-sm " +
            "text-text"
          }
        />
        <button
          type="submit"
          disabled={adding || newKey.trim() === ""}
          className={
            "rounded-[10px] border border-border px-3 py-1.5 text-sm " +
            "text-text transition-colors hover:border-accent " +
            "hover:text-accent disabled:opacity-50"
          }
        >
          {adding ? "Adding…" : "Add"}
        </button>
      </form>
    </section>
  );
}

function DeleteKeyButton({ id, onDeleted }: { id: string; onDeleted(): void }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(t);
  }, [armed]);

  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        if (!armed) {
          setArmed(true);
          return;
        }
        setBusy(true);
        api
          .deleteApiKey(id)
          .then(onDeleted)
          .catch(() => setBusy(false));
      }}
      className={
        "ml-auto rounded-md border px-2 py-0.5 text-xs transition-colors " +
        (armed
          ? "border-danger bg-danger/10 text-danger"
          : "border-border text-muted hover:border-danger hover:text-danger")
      }
    >
      {busy ? "…" : armed ? "really?" : "remove"}
    </button>
  );
}
