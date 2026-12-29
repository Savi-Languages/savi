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
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  className: string;
  label?: string;
  hidden?: boolean;
  disabled?: boolean;
  ariaDisabled?: boolean;
}) {
  return (
    <label className={className} hidden={hidden}>
      {children}
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        aria-label={label}
        aria-disabled={ariaDisabled}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
    </label>
  );
}
