import { useEffect, useRef, useState } from "react";
import { api } from "../lib/instances";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import PreferenceSwitch from "./PreferenceSwitch";
import FaultNotice from "./FaultNotice";
export default function TargetSettingsSection() {
  const [card, setCard] = useState(true),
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
  const save = async (key: "saviTargetsCard", value: boolean) => {
    const generation = revision.current,
      token = api.token;
    setBusy(true);
    setError(null);
    try {
      const winner = await api.putSetting(key, value, Date.now());
      if (generation !== revision.current || api.token !== token) return;
      if (key === "saviTargetsCard") setCard(winner.value !== false);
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
      <PreferenceSwitch
        className="flex min-h-11 items-center gap-3 text-sm"
        role="checkbox"
        inputFirst
        checked={card}
        disabled={busy}
        onChange={(checked) => void save("saviTargetsCard", checked)}
      >
        Show the pre-watch card in the extension
      </PreferenceSwitch>
      <p className="mt-1 text-sm text-muted">
        Heard targets enter Soak review automatically.
      </p>
      {error && <FaultNotice fault={error} />}
    </section>
  );
}
