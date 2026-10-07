import { useEffect, useRef, useState } from "react";
import { api } from "../lib/instances";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import FaultNotice from "./FaultNotice";
export default function TargetSettingsSection() {
  const [card, setCard] = useState(true),
    [anki, setAnki] = useState(false),
    [busy, setBusy] = useState(true),
    [error, setError] = useState<SaviError | null>(null);
  const revision = useRef(0);
  useEffect(() => {
    const generation = ++revision.current,
      token = api.token;
    void api
      .getSettings()
      .then(({ settings }) => {
        if (generation !== revision.current || api.token !== token) return;
        setCard(settings.saviTargetsCard?.value !== false);
        setAnki(settings.saviAutoMineToAnki?.value === true);
      })
      .catch((e) => {
        if (generation === revision.current)
          setError(
            toSaviError(e, {
              component: "ui.targetSettingsSection",
              code: "save_failed",
            }),
          );
      })
      .finally(() => {
        if (generation === revision.current) setBusy(false);
      });
    return () => {
      revision.current++;
    };
  }, []);
  const save = async (
    key: "saviTargetsCard" | "saviAutoMineToAnki",
    value: boolean,
  ) => {
    const generation = revision.current,
      token = api.token;
    setBusy(true);
    setError(null);
    try {
      const winner = await api.putSetting(key, value, Date.now());
      if (generation !== revision.current || api.token !== token) return;
      if (key === "saviTargetsCard") setCard(winner.value !== false);
      else setAnki(winner.value === true);
    } catch (e) {
      if (generation === revision.current)
        setError(
          toSaviError(e, {
            component: "ui.targetSettingsSection",
            code: "save_failed",
          }),
        );
    } finally {
      if (generation === revision.current) setBusy(false);
    }
  };
  return (
    <section
      className="rounded-card border border-border bg-surface p-4"
      aria-label="Target word settings"
    >
      <h2 className="font-medium">Target words</h2>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input
          type="checkbox"
          checked={card}
          disabled={busy}
          onChange={(event) =>
            void save("saviTargetsCard", event.target.checked)
          }
        />
        Show the pre-watch card in the extension
      </label>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input
          type="checkbox"
          checked={anki}
          disabled={busy}
          onChange={(event) =>
            void save("saviAutoMineToAnki", event.target.checked)
          }
        />
        Also export heard targets to Anki
      </label>
      <p className="mt-1 text-sm text-muted">
        Heard targets enter Savi review automatically. Optional Anki export
        creates cards in the “savi” deck through AnkiConnect. Changes apply when
        the extension prepares the next episode.
      </p>
      {error && <FaultNotice fault={error} />}
    </section>
  );
}
