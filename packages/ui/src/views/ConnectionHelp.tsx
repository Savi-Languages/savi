import { useEffect, useState } from "react";
import { ApiError } from "../lib/api";
import { api } from "../lib/instances";
import { pendingProgress } from "../lib/accountProgress";
import { withRequestTimeout } from "../lib/requestTimeout";
import { optionalAccountSubject } from "../lib/accountSubject";
import { useStudyAccountRevision } from "../lib/studyAccountRevision";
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

// Retain only completed check times while the app is open. Pending counts
// and service outcomes belong to the mounted panel, never another session.
const checkedAt = new Map<string, Date>();

function ServiceCheck({
  id,
  owner,
  offline,
  revision,
}: {
  id: Service;
  owner: string | null;
  offline: boolean;
  revision: number;
}) {
  const service = services[id];
  const key = owner && owner + id;
  const [attempt, retry] = useState(0);
  const [result, finish] = useState<{ label: string; at: Date }>();
  const [busy, checking] = useState(true);
  useEffect(() => {
    if (offline) return;
    let active = true;
    function complete(label: string) {
      if (!active) return;
      const at = new Date();
      if (key) {
        checkedAt.delete(key);
        checkedAt.set(key, at);
        if (checkedAt.size > 32)
          checkedAt.delete(checkedAt.keys().next().value!);
      }
      finish({ label, at });
      checking(false);
    }
    checking(true);
    void withRequestTimeout(service.check).then(complete, (error) => {
      const expired = error instanceof ApiError && error.status === 401;
      complete(
        expired
          ? "Sign-in expired"
          : navigator.onLine
            ? "Unavailable"
            : "Offline",
      );
    });
    return () => {
      active = false;
    };
  }, [service, offline, attempt, revision, key]);
  const state = offline ? "Offline" : busy ? "Checking…" : result?.label;
  // Settings can stay mounted while Account runs a more recent check.
  const last = offline && key ? (checkedAt.get(key) ?? result?.at) : result?.at;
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
          {last ? (
            <small>
              Last checked{" "}
              <time dateTime={last.toISOString()}>{last.toLocaleString()}</time>
            </small>
          ) : offline ? (
            <small>Not checked yet</small>
          ) : null}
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
  const accountRevision = useStudyAccountRevision();
  const subject = optionalAccountSubject(api.token);
  const owner = subject ? JSON.stringify([api.baseUrl, subject]) : null;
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
            key={accountRevision + id}
            id={id}
            owner={owner}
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
