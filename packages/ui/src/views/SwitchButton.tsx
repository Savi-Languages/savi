import type { ReactNode } from "react";

export default function SwitchButton({
  checked,
  onChange,
  children,
  className,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  return (
    <button
      type="button"
      className={className}
      role="switch"
      aria-label={label}
      aria-checked={checked}
      onClick={() => onChange(!checked)}
    >
      {children}
      <i aria-hidden="true" />
    </button>
  );
}
