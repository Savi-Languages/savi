import { useEffect, useState } from "react";
import { ApiError } from "../lib/api";
import { api } from "../lib/instances";
import { pendingProgress } from "../lib/accountProgress";
import { withRequestTimeout } from "../lib/requestTimeout";
import { optionalAccountSubject } from "../lib/accountSubject";
import Icon from "./Icon";
import "./connectionHelp.css";

const services = {
  account: {
    name: "Account",
    help: "Check your network and sign back in if your session expired.",
    async check() {
      const data = await api.getSettings("connectionHelp", { fresh: true });
      return data.offline ? "Offline" : "Connected";
    },
  },
  progress: {
    name: "Progress sync",
    help: "Retry in Check progress. Unsent work stays on this device.",
    async check() {
      const data = await pendingProgress();
      const n = data.activity + data.reading + data.listening;
      return n ? n + " pending" : "No pending changes";
    },
  },
  library: {
    name: "Audio library",
    help: "Check your Google Drive connection and audio folder.",
    async check() {
      return (await api.getDriveStatus()).connected
        ? "Connected"
        : "Check setup";
    },
  },
  subtitles: {
    name: "Subtitle service",
    help: "Check your OpenSubtitles key and download quota in Subtitle keys.",
    async check() {
      const data = await api.listApiKeys("opensubtitles");
      return data.keys.some(
        (k) =>
          k.provider === "opensubtitles" && k.exhaustedUntilMs <= Date.now(),
      )
        ? "Configured"
        : "Check setup";
    },
  },
};
type Service = keyof typeof services;

function ServiceCheck({
  id,
  offline,
  revision,
}: {
  id: Service;
  offline: boolean;
  revision: number;
}) {
  const service = services[id];
  const [attempt, retry] = useState(0);
  const [result, finish] = useState<{ label: string; at: Date }>();
  const [busy, checking] = useState(true);
  useEffect(() => {
    if (offline) return;
    let active = true;
    checking(true);
    void withRequestTimeout(service.check)
      .then(
        (label) => {
          if (active) finish({ label, at: new Date() });
        },
        (error) => {
          if (!active) return;
          const expired = error instanceof ApiError && error.status === 401;
          finish({
            label: expired
              ? "Sign-in expired"
              : navigator.onLine
                ? "Unavailable"
                : "Offline",
            at: new Date(),
          });
        },
      )
      .finally(() => {
        if (active) checking(false);
      });
    return () => {
      active = false;
    };
  }, [service, offline, attempt, revision]);
  const state = offline ? "Offline" : busy ? "Checking…" : result?.label;
  const ok =
    state === "Connected" ||
    state === "Configured" ||
    state === "No pending changes";
  return (
    <details>
      <summary className="settings-entry" data-connected={ok}>
        <Icon name={ok ? "check" : "warning"} size={20} />
        <span>
          {service.name}
          <small role="status">{state}</small>
          {result && (
            <small>
              Last checked{" "}
              <time dateTime={result.at.toISOString()}>
                {result.at.toLocaleTimeString()}
              </time>
            </small>
          )}
        </span>
      </summary>
      <p>
        {offline
          ? "Reconnect to check. Saved items remain on this device."
          : state === "Sign-in expired"
            ? "Sign back in with the same account to continue."
            : service.help}
      </p>
      <button
        type="button"
        disabled={offline || busy}
        onClick={() => {
          if (id === "account") api.retrySettingsConnection();
          retry((n) => n + 1);
        }}
      >
        <Icon name="refresh" size={18} /> Recheck {service.name}
      </button>
    </details>
  );
}

export default function ConnectionHelp({ drive }: { drive: boolean }) {
  const [revision, retry] = useState(0);
  const [offline, setOffline] = useState(!navigator.onLine);
  const owner = JSON.stringify([
    api.baseUrl,
    optionalAccountSubject(api.token),
  ]);
  useEffect(() => {
    const change = () => setOffline(!navigator.onLine);
    window.addEventListener("online", change);
    window.addEventListener("offline", change);
    return () => {
      window.removeEventListener("online", change);
      window.removeEventListener("offline", change);
    };
  }, []);
  return (
    <section className="connection-help">
      <p>
        {offline
          ? "You’re offline. Reconnect to check again."
          : "Expand a service for help or to check it again."}
      </p>
      {(Object.keys(services) as Service[]).map((id) =>
        id === "library" && !drive ? null : (
          <ServiceCheck
            key={owner + id}
            id={id}
            offline={offline}
            revision={revision}
          />
        ),
      )}
      <button
        type="button"
        onClick={() => {
          setOffline(!navigator.onLine);
          retry((n) => n + 1);
        }}
      >
        <Icon name="refresh" size={18} /> Check again
      </button>
      <h2>Troubleshooting</h2>
      <p>
        Keep this device signed in while changes are pending. You can still open
        downloaded books and recordings offline.
      </p>
    </section>
  );
}
