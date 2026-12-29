import type { ReactNode } from "react";
import PreferenceSwitch from "../PreferenceSwitch";

type SettingsToggleProps = {
  title: string;
  description: ReactNode;
  children?: ReactNode;
  inputId?: string;
  describedBy?: string;
  disabled?: boolean;
  checked: boolean;
  onChange(checked: boolean): void;
};

export default function SettingsToggle({
  title,
  description,
  children,
  describedBy,
  ...control
}: SettingsToggleProps) {
  return (
    <section className="settings-item">
      <PreferenceSwitch
        role="checkbox"
        className="settings-toggle"
        inputClassName="h-5 w-5 accent-[var(--color-accent)]"
        describedBy={describedBy}
        {...control}
      >
        <span>{title}</span>
      </PreferenceSwitch>
      <p id={describedBy} className="text-sm text-muted">
        {description}
      </p>
      {children}
    </section>
  );
}
