import type { ReactNode } from "react";

type PreferenceSwitchProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
  hidden?: boolean;
  disabled?: boolean;
  ariaDisabled?: boolean;
  role?: "checkbox" | "switch";
  inputFirst?: boolean;
  inputClassName?: string;
  inputId?: string;
  describedBy?: string;
} & (
  | { label: string; children?: ReactNode }
  | { label?: string; children: ReactNode }
);

export default function PreferenceSwitch({
  checked,
  onChange,
  children,
  className,
  label,
  hidden,
  disabled,
  ariaDisabled,
  role = "switch",
  inputFirst,
  inputClassName,
  inputId,
  describedBy,
}: PreferenceSwitchProps) {
  const input = (
    <input
      type="checkbox"
      className={inputClassName}
      id={inputId}
      aria-describedby={describedBy}
      role={role}
      checked={checked}
      aria-label={label}
      aria-disabled={ariaDisabled}
      disabled={disabled}
      onChange={(event) => onChange(event.currentTarget.checked)}
    />
  );
  return (
    <label className={className} hidden={hidden} htmlFor={inputId}>
      {inputFirst && input}
      {children}
      {!inputFirst && input}
    </label>
  );
}
