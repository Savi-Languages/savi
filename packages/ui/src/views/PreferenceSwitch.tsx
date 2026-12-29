import type { ReactNode } from "react";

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
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  className?: string;
  label?: string;
  hidden?: boolean;
  disabled?: boolean;
  ariaDisabled?: boolean;
  role?: "checkbox" | "switch";
  inputFirst?: boolean;
  inputClassName?: string;
  inputId?: string;
  describedBy?: string;
}) {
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
    <label className={className} hidden={hidden}>
      {inputFirst && input}
      {children}
      {!inputFirst && input}
    </label>
  );
}
