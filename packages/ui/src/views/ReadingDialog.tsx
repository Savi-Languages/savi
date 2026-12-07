import { useEffect, useRef, type ReactNode } from "react";
import Icon from "./Icon";

const openDialogs = new Set<HTMLDialogElement>();
export default function ReadingDialog({
  title,
  onClose,
  children,
  sheet = false,
  footer,
  dismissOnBackdrop = true,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  sheet?: boolean;
  footer?: ReactNode;
  dismissOnBackdrop?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const back = (event: Event) => {
      if (event.defaultPrevented || !ref.current?.open) return;
      if (Array.from(openDialogs).at(-1) !== ref.current) return;
      event.preventDefault();
      close.current();
    };
    window.addEventListener("savi:native-back", back, true);
    return () => window.removeEventListener("savi:native-back", back, true);
  }, []);
  useEffect(() => {
    const el = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    if (!el) return;
    if (!el.open) el.showModal();
    openDialogs.add(el);
    return () => {
      openDialogs.delete(el);
      el.close();
      previous?.focus({ preventScroll: true });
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
        if (dismissOnBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      <div onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>{title}</h2>
          <button type="button" aria-label={`Close ${title}`} onClick={onClose}>
            <Icon name="x" size={20} />
          </button>
        </header>
        <div className="reading-dialog-body">{children}</div>
        {footer && <footer className="reading-dialog-footer">{footer}</footer>}
      </div>
    </dialog>
  );
}
