import { useEffect, useRef, type ReactNode } from "react";
export default function ReadingDialog({
  title,
  onClose,
  children,
  sheet = false,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  sheet?: boolean;
  footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const back = (event: Event) => {
      if (event.defaultPrevented || !ref.current?.open) return;
      event.preventDefault();
      close.current();
    };
    window.addEventListener("savi:native-back", back);
    return () => window.removeEventListener("savi:native-back", back);
  }, []);
  useEffect(() => {
    const el = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    if (el && !el.open) el.showModal();
    return () => {
      el?.close();
      previous?.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`reading-dialog ${sheet ? "reading-dialog-sheet" : ""}`}
      aria-label={title}
      onCancel={(e) => {
        // File-input cancellation bubbles too; only a dialog dismissal closes
        // the sheet.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>{title}</h2>
          <button type="button" aria-label={`Close ${title}`} onClick={onClose}>
            ×
          </button>
        </header>
        <div className="reading-dialog-body">{children}</div>
        {footer && <footer className="reading-dialog-footer">{footer}</footer>}
      </div>
    </dialog>
  );
}
