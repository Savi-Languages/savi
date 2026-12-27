import { type ReactNode, useEffect, useState } from "react";
import { languageLabel } from "../coast/languageLabel";
import { pendingProgress, onProgressSync } from "../lib/accountProgress";
import { useAppLang } from "../lib/appLang";
import { goBack, navigate } from "../lib/navigation";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import ProgressSyncPanel from "./ProgressSyncPanel";
import "../coast/account.css";

interface Props {
  email?: string;
  privacyOnly?: boolean;
  privacy: ReactNode;
  audio: ReactNode;
  providers: ReactNode;
  practice: ReactNode;
  recovery: ReactNode;
  status: string | null;
  earlier: number;
  signOut?: () => void;
  filter: string;
}
export default function AccountSettings({
  email,
  privacyOnly,
  privacy,
  audio,
  providers,
  practice,
  recovery,
  status,
  earlier,
  signOut,
  filter,
}: Props) {
  const lang = useAppLang();
  const [open, setOpen] = useState(false);
  const [action, show] = useState("");
  const [detail, openDetail] = useState("");
  const [changes, setChanges] = useState<number | null>();

  useEffect(() => {
    if (!open) return;
    setChanges(undefined);
    let revision = 0;
    function refresh() {
      const current = ++revision;
      void pendingProgress().then(
        (v) => {
          if (current === revision)
            setChanges(v.activity + v.reading + v.listening);
        },
        () => {
          if (current === revision) setChanges(null);
        },
      );
    }
    refresh();
    const stop = onProgressSync(refresh);
    return () => {
      revision++;
      stop();
    };
  }, [open, action]);
  const name = email?.split("@")[0] || "Soak account";
  const profile = (
    <span className="account-id">
      <b aria-hidden="true">{Array.from(name)[0]?.toUpperCase()}</b>
      <span>
        <strong>{name}</strong>
        {email && <small>{email}</small>}
      </span>
    </span>
  );
  const close = () => {
    openDetail("");
    show("");
  };
  const earlierContents = (
    <>
      {earlier > 0
        ? recovery
        : !status && <p>No unassigned activity on this device.</p>}
      {status && <p role="status">{status}</p>}
    </>
  );
  const detailDialog = detail && (
    <ReadingDialog
      title={detail}
      page={detail !== "Earlier activity"}
      onClose={() => openDetail("")}
    >
      {detail === "Recording audio" && audio}
      {detail === "AI providers" && providers}
      {detail === "Transcript settings" && (
        <div className="settings-group-body">{privacy}</div>
      )}
      {detail === "Earlier activity" && earlierContents}
      {detail === "Deliberate practice" && practice}
      {detail === "Saved passages and positions" && <ProgressSyncPanel />}
    </ReadingDialog>
  );
  const summary =
    changes === undefined
      ? "Checking…"
      : changes === null
        ? "Unavailable"
        : changes
          ? changes + (changes === 1 ? " change waiting" : " changes waiting")
          : "Up to date";
  const privacyDialog = (
    <ReadingDialog
      page
      title="Privacy and sync"
      onClose={privacyOnly ? goBack : close}
    >
      <button
        className="coast-sheet-row"
        onClick={() => openDetail("Saved passages and positions")}
      >
        <Icon name="cloud" />
        <span>
          Saved passages and positions<small>Automatic when signed in</small>
        </span>
      </button>
      <div className="settings-group-body">{privacy}</div>
      <button
        className="coast-sheet-row"
        onClick={() => openDetail("Recording audio")}
      >
        <Icon name="headphones" />
        <span>
          Recording audio<small>Google Drive sync and storage</small>
        </span>
      </button>
      <h3 className="coast-account-section">Study data</h3>
      <button
        className="coast-sheet-row"
        onClick={() => openDetail("Deliberate practice")}
      >
        <Icon name="stats" />
        <span>
          Deliberate practice
          <small>Apps counted as focused listening</small>
        </span>
      </button>
      <button
        className="coast-sheet-row coast-privacy-note"
        onClick={() => openDetail("AI providers")}
      >
        <Icon name="privacy" />
        <span>
          Translation and study can send selected passages to a provider even
          when transcript sync is off.<small>AI providers</small>
        </span>
      </button>
      <button
        className="coast-sheet-row"
        onClick={() => openDetail("Earlier activity")}
      >
        <Icon name="clock" />
        <span>Unassigned activity</span>
      </button>
      {detailDialog}
    </ReadingDialog>
  );
  if (privacyOnly) return privacyDialog;
  return (
    <div
      className="settings-group"
      hidden={
        !"account email privacy earlier activity sign out".includes(filter)
      }
    >
      <button
        className="pref-row profile-row"
        aria-label="Account"
        onClick={() => setOpen(true)}
      >
        {profile}
      </button>
      {open && (
        <ReadingDialog page title="Account" onClose={() => setOpen(false)}>
          <div className="account-card">
            {profile}
            <dl>
              <div>
                <dt>Learning language</dt>
                <dd>{languageLabel(lang)}</dd>
              </div>
              <div>
                <dt>Account progress</dt>
                <dd>{summary}</dd>
              </div>
            </dl>
          </div>
          {(
            [
              ["privacy", "Privacy and sync"],
              ["refresh", "Check progress"],
              ["clock", "Earlier activity"],
              ["warning", "Help with connections"],
            ] as const
          ).map(([icon, label]) => (
            <button
              key={label}
              className="coast-sheet-row"
              onClick={() => show(label)}
            >
              <Icon name={icon} />
              <span>{label}</span>
            </button>
          ))}
          {signOut && (
            <button
              className="coast-sheet-row account-exit"
              onClick={() => show("Sign out?")}
            >
              <Icon name="signOut" />
              <span>Sign out</span>
            </button>
          )}
          {action === "Privacy and sync" && privacyDialog}
          {action === "Check progress" && (
            <ReadingDialog page title="Account progress" onClose={close}>
              <ProgressSyncPanel />
              <button
                className="coast-sheet-row"
                onClick={() => openDetail("Transcript settings")}
              >
                <Icon name="privacy" />
                <span>Transcript settings</span>
              </button>
              <button
                className="coast-sheet-row"
                onClick={() => openDetail("Earlier activity")}
              >
                <Icon name="clock" />
                <span>Earlier activity</span>
              </button>
              <button
                className="coast-sheet-row"
                onClick={() => navigate({ page: "reading", downloads: true })}
              >
                <Icon name="download" />
                <span>Downloads</span>
              </button>
              {detailDialog}
            </ReadingDialog>
          )}
          {action === "Earlier activity" && (
            <ReadingDialog title={action} onClose={close}>
              {earlierContents}
            </ReadingDialog>
          )}
          {action === "Help with connections" && (
            <ReadingDialog title={action} onClose={close}>
              <p>
                Check your network and confirm you’re signed in to the same
                account on both devices. Check progress to retry pending
                uploads.
              </p>
              <button
                className="coast-sheet-row"
                onClick={() => show("Check progress")}
              >
                <Icon name="refresh" />
                <span>Check progress</span>
              </button>
              <button
                className="coast-sheet-row"
                onClick={() => show("Privacy and sync")}
              >
                <Icon name="privacy" />
                <span>Privacy and sync</span>
              </button>
            </ReadingDialog>
          )}
          {action === "Sign out?" && signOut && (
            <ReadingDialog
              title={action}
              onClose={close}
              footer={
                <div className="account-actions">
                  <button onClick={close}>Cancel</button>
                  <button
                    onClick={() => {
                      close();
                      setOpen(false);
                      signOut();
                    }}
                  >
                    <Icon name="signOut" size={18} /> Sign out
                  </button>
                </div>
              }
            >
              {profile}
              <p className="account-note">
                Recordings and local data stay on this device. Unsent changes
                stay with this account.
              </p>
              {changes !== 0 && (
                <button
                  className="coast-pending-progress"
                  onClick={() => show("Check progress")}
                >
                  <Icon name="warning" />
                  <span>
                    {changes == null
                      ? changes === null
                        ? "Couldn’t check sync status"
                        : "Checking sync status…"
                      : summary + " to sync."}
                    <small>Check progress</small>
                  </span>
                </button>
              )}
            </ReadingDialog>
          )}
        </ReadingDialog>
      )}
    </div>
  );
}
