import { useEffect, useState } from "react";
import { guardAccount } from "../lib/accountSubject";
import { useAppLang } from "../lib/appLang";
import { api } from "../lib/instances";
import { watchReviewRequest } from "../lib/watchReview";
import PreferenceSwitch from "./PreferenceSwitch";

interface Activity {
  backgroundEnabled?: boolean;
  vocabularyOwned?: boolean;
  dailyLimit?: number;
  workerHealth?: string;
  workerReady?: boolean;
  contentProgress?: Array<{ status: string; count: number }>;
  aiDecisions: Array<{
    id: string;
    lang: string;
    lineText: string;
    reason: string;
  }>;
}

const preparing = ["staged", "queued", "running", "retry"];
const prepared = ["ready", "complete"];
const blocked = ["failed", "deferred", "source_blocked"];

export default function ReviewPreparationOptions() {
  const lang = useAppLang();
  const [activity, setActivity] = useState<Activity>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const checkAccount = guardAccount(api);
    let fetching = false;
    const refresh = async () => {
      if (fetching || document.hidden) return;
      fetching = true;
      try {
        const result = await watchReviewRequest<Activity>(
          "/activity",
          "GET",
          undefined,
          controller.signal,
        );
        checkAccount();
        if (!controller.signal.aborted) setActivity(result);
      } catch {
        // Older servers may lack the activity endpoint.
      } finally {
        fetching = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 20_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [revision]);

  const supported = activity?.workerReady !== undefined;
  const enabled = activity?.backgroundEnabled === true;
  const report = activity?.contentProgress ?? [];
  const count = (statuses: string[]) =>
    report.reduce(
      (sum, row) => sum + (statuses.includes(row.status) ? row.count : 0),
      0,
    );
  const decisions =
    activity?.aiDecisions?.filter((decision) => decision.lang === lang) ?? [];

  async function change(write: () => Promise<unknown>) {
    const checkAccount = guardAccount(api);
    setBusy(true);
    setError("");
    try {
      await write();
      checkAccount();
      setRevision((n) => n + 1);
    } catch {
      setError("Couldn’t save the change. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PreferenceSwitch
        className="flex items-start gap-3"
        role="checkbox"
        inputFirst
        inputClassName="mt-1"
        checked={enabled}
        disabled={busy || !supported || (!enabled && !activity?.workerReady)}
        onChange={(checked) =>
          void change(() =>
            api.putSetting("saviBackgroundReview", checked, Date.now()),
          )
        }
      >
        <span>
          <strong className="block text-sm">
            Prepare vocabulary in the background
          </strong>
          <span className="text-xs text-muted">
            Analyze synced Japanese transcripts and Reading documents. This can
            use your AI keys and incur charges while the app is closed.
          </span>
          {activity && !supported && (
            <span className="block text-xs text-muted">
              Available after the background-review server update.
            </span>
          )}
          {supported && !enabled && !activity?.workerReady && (
            <span className="block text-xs text-muted">
              Preparation has not run recently. Check back later.
            </span>
          )}
        </span>
      </PreferenceSwitch>
      {activity?.dailyLimit !== undefined && (
        <label className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm">
            {enabled || activity?.vocabularyOwned
              ? "New vocabulary items per day"
              : "New hover items per day"}
          </span>
          <select
            value={activity.dailyLimit}
            disabled={busy}
            onChange={(event) => {
              const value = Number(event.target.value);
              void change(() =>
                api.putSetting("saviDailyAdmissions", value, Date.now()),
              );
            }}
          >
            {Array.from({ length: 21 }, (_, n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      )}
      {enabled && (
        <>
          {activity?.workerHealth &&
            !["healthy", "idle"].includes(activity.workerHealth) && (
              <p role="alert" className="text-sm">
                Vocabulary preparation is waiting for the background service.
                Your requests are saved.
              </p>
            )}
          <p role="status" className="text-sm text-muted">
            Background vocabulary: {count(preparing)} preparing,{" "}
            {count(prepared)} prepared, {count(blocked)} need attention.
          </p>
          {count(blocked) > 0 && (
            <button
              className="text-accent linklike"
              disabled={busy}
              onClick={() =>
                void change(() => watchReviewRequest("/retry", "POST", {}))
              }
            >
              Retry vocabulary analysis
            </button>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {decisions.length > 0 && (
        <details className="rounded-xl border border-border p-4">
          <summary className="text-sm">AI activity</summary>
          <ul className="mt-2 space-y-2 text-sm">
            {decisions.map((decision) => (
              <li key={decision.id}>
                <span lang={decision.lang}>{decision.lineText}</span>
                <p className="text-muted">{decision.reason}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
