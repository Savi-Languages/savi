import type { ReactNode } from "react";

export function DriveConfirmationActions({
  disabled,
  onConfirm,
  onDismiss,
  confirmLabel,
  dismissLabel,
}: {
  disabled: boolean;
  onConfirm(): void;
  onDismiss(): void;
  confirmLabel: ReactNode;
  dismissLabel: string;
}) {
  return (
    <div className="row-between">
      <button className="linklike" disabled={disabled} onClick={onConfirm}>
        {confirmLabel}
      </button>
      <button className="linklike" disabled={disabled} onClick={onDismiss}>
        {dismissLabel}
      </button>
    </div>
  );
}
