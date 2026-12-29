import { useEffect, useRef, useState } from "react";
import { optionalAccountSubject } from "./accountSubject";
import { api } from "./instances";

export const admissionLimits = [0, 1, 3, 5, 10, 20];

const defaults = {
  saviDailyAdmissions: 3,
  saviSavePausedHovers: false,
  saviAutoAdmit: false,
  saviRecordedHistoryComplete: false,
};

export type SubtitleReviewToggle = Exclude<
  keyof typeof defaults,
  "saviDailyAdmissions"
>;

export function useSubtitleReviewPreferences({
  episode = false,
  enabled = true,
}: { episode?: boolean; enabled?: boolean } = {}) {
  const [values, setValues] = useState(defaults);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [retry, refresh] = useState(0);
  const [owner] = useState(() => optionalAccountSubject(api.token));
  const mounted = useRef(false);
  const writing = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setReady(false);
    setError("");
    if (!enabled || owner !== optionalAccountSubject(api.token)) return;
    let active = true;
    // Older episode-review hosts are also queried through the full settings
    // resource. The newer subtitle sheet uses its focused settings section.
    const request = episode
      ? api.getSettings()
      : api.getSettings("subtitleReview", { fresh: true });
    request
      .then(({ settings }) => {
        if (!active || owner !== optionalAccountSubject(api.token)) return;
        const count = Number(settings.saviDailyAdmissions?.value ?? 3);
        setValues({
          saviDailyAdmissions: admissionLimits.includes(count) ? count : 3,
          saviSavePausedHovers: settings.saviSavePausedHovers?.value === true,
          saviAutoAdmit: settings.saviAutoAdmit?.value === true,
          saviRecordedHistoryComplete:
            settings.saviRecordedHistoryComplete?.value === true,
        });
        setReady(true);
      })
      .catch(() => {
        if (!active || owner !== optionalAccountSubject(api.token)) return;
        setError(
          episode
            ? "Couldn’t refresh review preferences."
            : "Couldn’t load subtitle settings.",
        );
      });
    return () => {
      active = false;
    };
  }, [enabled, episode, owner, retry]);

  async function save<Key extends keyof typeof defaults>(
    key: Key,
    value: (typeof defaults)[Key],
  ) {
    if (
      !enabled ||
      !ready ||
      writing.current ||
      owner !== optionalAccountSubject(api.token)
    ) {
      return;
    }
    writing.current = true;
    setSaving(true);
    setError("");
    try {
      const row = await api.putSetting(key, value, Date.now());
      if (!mounted.current || owner !== optionalAccountSubject(api.token))
        return;
      if (typeof row.value !== typeof value) throw Error();
      setValues((old) => ({ ...old, [key]: row.value }));
    } catch {
      if (mounted.current && owner === optionalAccountSubject(api.token))
        setError("Change not saved. Check your connection and try again.");
    } finally {
      writing.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  return {
    values,
    save,
    disabled: !ready || saving,
    saving,
    error,
    reload: () => refresh((count) => count + 1),
  };
}
