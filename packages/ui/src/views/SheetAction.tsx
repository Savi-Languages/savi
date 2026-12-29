import type { ReactNode } from "react";
import Icon, { type IconName } from "./Icon";

export function SheetAction({
  icon,
  children,
  detail,
  detailIsStatus,
  onClick,
  className,
  disabled,
}: {
  icon: IconName;
  children: ReactNode;
  detail?: ReactNode;
  detailIsStatus?: boolean;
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
        {detail != null && (
          <small role={detailIsStatus ? "status" : undefined}>{detail}</small>
        )}
      </span>
    </button>
  );
}
