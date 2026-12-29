import { TitleAndDescription } from "./TitleAndDescription";
import { DefinitionList } from "./DefinitionRow";
import { SheetAction } from "./SheetAction";
import { type ReactNode, useEffect, useState } from "react";
import { languageLabel } from "./languageLabel";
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
      <TitleAndDescription
        title={name}
        description={email ? email : undefined}
      />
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
      <SheetAction
        icon="cloud"
        detail="Automatic when signed in"
        onClick={() => openDetail("Saved passages and positions")}
      >
        Saved passages and positions
      </SheetAction>
      <div className="settings-group-body">{privacy}</div>
      <SheetAction
        icon="headphones"
        detail="Google Drive sync and storage"
        onClick={() => openDetail("Recording audio")}
      >
        Recording audio
      </SheetAction>
      <h3 className="coast-account-section">Study data</h3>
      <SheetAction
        icon="stats"
        detail="Apps counted as focused listening"
        onClick={() => openDetail("Deliberate practice")}
      >
        Deliberate practice
      </SheetAction>
      <SheetAction
        icon="privacy"
        detail="AI providers"
        className="coast-privacy-note"
        onClick={() => openDetail("AI providers")}
      >
        Translation and study can send selected passages to a provider even when
        transcript sync is off.
      </SheetAction>
      <SheetAction icon="clock" onClick={() => openDetail("Earlier activity")}>
        Unassigned activity
      </SheetAction>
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
            <DefinitionList
              items={{
                "Learning language": languageLabel(lang),
                "Account progress": summary,
              }}
            />
          </div>
          {(
            [
              ["privacy", "Privacy and sync"],
              ["refresh", "Check progress"],
              ["clock", "Earlier activity"],
              ["warning", "Help with connections"],
            ] as const
          ).map(([icon, label]) => (
            <SheetAction key={label} icon={icon} onClick={() => show(label)}>
              {label}
            </SheetAction>
          ))}
          {signOut && (
            <SheetAction
              icon="signOut"
              className="account-exit"
              onClick={() => show("Sign out?")}
            >
              Sign out
            </SheetAction>
          )}
          {action === "Privacy and sync" && privacyDialog}
          {action === "Check progress" && (
            <ReadingDialog page title="Account progress" onClose={close}>
              <ProgressSyncPanel />
              <SheetAction
                icon="privacy"
                onClick={() => openDetail("Transcript settings")}
              >
                Transcript settings
              </SheetAction>
              <SheetAction
                icon="clock"
                onClick={() => openDetail("Earlier activity")}
              >
                Earlier activity
              </SheetAction>
              <SheetAction
                icon="download"
                onClick={() => navigate({ page: "reading", downloads: true })}
              >
                Downloads
              </SheetAction>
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
              <SheetAction
                icon="refresh"
                onClick={() => show("Check progress")}
              >
                Check progress
              </SheetAction>
              <SheetAction
                icon="privacy"
                onClick={() => show("Privacy and sync")}
              >
                Privacy and sync
              </SheetAction>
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
