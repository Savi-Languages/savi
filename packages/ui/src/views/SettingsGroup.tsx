import ReadingDialog from "./ReadingDialog";
import { createContext, useContext, useState, type ReactNode } from "react";
import Icon, { type IconName } from "./Icon";
import "./settingsGroup.css";

export const PreferenceFilter = createContext("");
export function PreferencePage({
  title,
  icon,
  children,
  keywords = "",
}: {
  title: string;
  icon: IconName;
  children: ReactNode;
  keywords?: string;
}) {
  const filter = useContext(PreferenceFilter);
  const [state, setState] = useState<"new" | "open" | "closed">("new");
  return (
    <div
      className="settings-group"
      hidden={!(title + " " + keywords).toLowerCase().includes(filter)}
    >
      <button
        type="button"
        className="pref-row"
        aria-haspopup="dialog"
        onClick={() => setState("open")}
      >
        <Icon name={icon} size={20} />
        <span>{title}</span>
      </button>
      {state !== "new" && (
        <ReadingDialog
          page
          active={state === "open"}
          title={title}
          onClose={() => setState("closed")}
        >
          <div className="settings-group-body">{children}</div>
        </ReadingDialog>
      )}
    </div>
  );
}

export default function SettingsGroup({
  title,
  icon,
  children,
}: {
  title: string;
  icon: IconName;
  children: ReactNode;
}) {
  // Opened forms stay mounted so closing a group preserves work in progress.
  const [visited, setVisited] = useState(false);
  const filter = useContext(PreferenceFilter);
  return (
    <details
      hidden={!title.toLowerCase().includes(filter)}
      className="settings-group"
      onToggle={(e) => {
        if (e.currentTarget.open) setVisited(true);
      }}
    >
      <summary>
        <Icon name={icon} size={20} />
        <span>{title}</span>
      </summary>
      {visited && <div className="settings-group-body">{children}</div>}
    </details>
  );
}
