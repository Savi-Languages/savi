import { useEffect, useState } from "react";
import { api } from "../lib/instances";
import { pendingProgress } from "../lib/accountProgress";
import { withRequestTimeout } from "../lib/requestTimeout";
import Icon from "./Icon";
import "./connectionHelp.css";

async function checkConnections(drive: boolean) {
  const [account, progress, library, subtitles] = await Promise.allSettled([
    withRequestTimeout(() =>
      api.getSettings("connectionHelp", { fresh: true }),
    ),
    withRequestTimeout(pendingProgress),
    drive ? withRequestTimeout(() => api.getDriveStatus()) : null,
    withRequestTimeout(() => api.listApiKeys("opensubtitles")),
  ]);
  const pending =
    progress.status === "fulfilled"
      ? progress.value.activity +
        progress.value.reading +
        progress.value.listening
      : null;
  const reachable = account.status === "fulfilled";
  return [
    reachable ? "Connected" : "Unavailable",
    pending === null
      ? "Unavailable"
      : pending
        ? `${pending} pending`
        : reachable
          ? "Up to date"
          : "No pending changes",
    library.status === "rejected"
      ? "Unavailable"
      : library.value?.connected
        ? "Connected"
        : "Check setup",
    subtitles.status === "rejected"
      ? "Unavailable"
      : subtitles.value.keys.some(
            (k) =>
              k.provider === "opensubtitles" &&
              k.exhaustedUntilMs <= Date.now(),
          )
        ? "Configured"
        : "Check setup",
  ];
}

const guidance = [
  ["Account", "Check your network and sign back in if your session expired."],
  ["Progress sync", "Open Account to sync changes before signing out."],
  ["Audio library", "Check your Google Drive connection and audio folder."],
  [
    "Subtitle service",
    "Check your OpenSubtitles key and download quota in Subtitle keys.",
  ],
];

export default function ConnectionHelp({ drive }: { drive: boolean }) {
  const [attempt, retry] = useState(0);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [results, setResults] = useState<string[]>([]);
  useEffect(() => {
    const change = () => setOffline(!navigator.onLine);
    window.addEventListener("online", change);
    window.addEventListener("offline", change);
    return () => {
      window.removeEventListener("online", change);
      window.removeEventListener("offline", change);
    };
  }, []);
  useEffect(() => {
    let active = true;
    setResults([]);
    if (!offline)
      void checkConnections(drive).then((values) => {
        if (active) setResults(values);
      });
    return () => {
      active = false;
    };
  }, [attempt, offline, drive]);
  return (
    <section className="connection-help">
      <p role="status">
        {offline
          ? "You’re offline. Reconnect to check again."
          : results.length
            ? "Connection checks complete."
            : "Checking connections…"}
      </p>
      {guidance.map(([name, help], i) => {
        if (i === 2 && !drive) return null;
        const state = offline ? "Offline" : (results[i] ?? "Checking…");
        const ok = ["Connected", "Up to date", "Configured"].includes(state);
        return (
          <details key={name}>
            <summary className="settings-entry" data-connected={ok}>
              <Icon name={ok ? "check" : "warning"} size={20} />
              <span>
                {name}
                <small>{state}</small>
              </span>
            </summary>
            <p>{help}</p>
          </details>
        );
      })}
      <button
        type="button"
        disabled={!offline && !results.length}
        onClick={() => {
          setOffline(!navigator.onLine);
          retry((v) => v + 1);
        }}
      >
        <Icon name="refresh" size={18} /> Check again
      </button>
      <h2>Troubleshooting</h2>
      <p>
        Expand a service above for help. Check your network before retrying.
        Keep this device signed in while changes are pending.
      </p>
    </section>
  );
}
