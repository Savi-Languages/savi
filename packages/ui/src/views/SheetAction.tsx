import type { ReactNode } from "react";
import Icon, { type IconName } from "./Icon";

export function SheetAction({
  icon,
  children,
  detail,
  onClick,
  className,
  disabled,
}: {
  icon: IconName;
  children: ReactNode;
  detail?: ReactNode;
  onClick(): void;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={["coast-sheet-row", className].filter(Boolean).join(" ")}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} />
      <span>
        {children}
        {detail != null && <small>{detail}</small>}
      </span>
    </button>
  );
}
