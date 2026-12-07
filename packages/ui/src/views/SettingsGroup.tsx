import { useState, type ReactNode } from "react";
import Icon, { type IconName } from "./Icon";
import "./settingsGroup.css";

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
  return (
    <details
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
