import "../coast/dialog.css";
import { useEffect, useRef, type ReactNode } from "react";
import Icon from "./Icon";

const openDialogs = new Set<HTMLDialogElement>();
function outsidePanel(dialog: HTMLDialogElement, x: number, y: number) {
  const { left, top, right, bottom } = dialog.getBoundingClientRect();
  return x < left || y < top || x >= right || y >= bottom;
}
export default function ReadingDialog({
  title,
  surface,
  heading,
  tools,
  onClose,
  children,
  sheet = false,
  page = false,
  active = true,
  footer,
  dismissOnBackdrop = true,
}: {
  title: string;
  surface?:
    | "tools"
    | "player"
    | "preferences"
    | "search"
    | "word"
    | "sentence"
    | "selection"
    | "discussion";
  heading?: string;
  tools?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  sheet?: boolean;
  page?: boolean;
  active?: boolean;
  footer?: ReactNode;
  dismissOnBackdrop?: boolean;
}) {
  const fullPage = page || title === "Search";
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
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
    // A mixed review card lives inside Coast Studio's shadow root.
    // The host alone cannot restore keyboard focus to the action inside.
    let previous = document.activeElement;
    while (previous?.shadowRoot?.activeElement) {
      previous = previous.shadowRoot.activeElement;
    }
    if (!el || !active) return;
    if (!el.open) {
      if (el.showModal) el.showModal();
      else el.setAttribute("open", "");
    }
    openDialogs.add(el);
    return () => {
      openDialogs.delete(el);
      if (el.close) el.close();
      else el.removeAttribute("open");
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [active]);
  return (
    <dialog
      ref={ref}
      data-reader={surface}
      data-page={fullPage || undefined}
      data-coast-sheet={!fullPage || undefined}
      className={
        "coast-dialog reading-dialog" + (sheet ? " reading-dialog-sheet" : "")
      }
      aria-label={title}
      onCancel={(e) => {
        // File-input cancellation bubbles too; only a dialog dismissal closes
        // the sheet.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
      onPointerDownCapture={(e) => {
        backdropPress.current =
          dismissOnBackdrop &&
          e.isPrimary &&
          e.button === 0 &&
          e.target === e.currentTarget &&
          outsidePanel(e.currentTarget, e.clientX, e.clientY);
      }}
      onPointerCancel={() => {
        backdropPress.current = false;
      }}
      onClick={(e) => {
        e.stopPropagation();
        const startedOutside = backdropPress.current;
        backdropPress.current = false;
        if (
          startedOutside &&
          e.target === e.currentTarget &&
          outsidePanel(e.currentTarget, e.clientX, e.clientY)
        )
          onClose();
      }}
    >
      <div>
        <header>
          {heading !== "" && <h2>{heading ?? title}</h2>}
          {tools}
          <button type="button" aria-label={`Close ${title}`} onClick={onClose}>
            <Icon name={fullPage ? "back" : "x"} size={20} />
          </button>
        </header>
        <div className="reading-dialog-body">{children}</div>
        {footer && <footer className="reading-dialog-footer">{footer}</footer>}
      </div>
    </dialog>
  );
}
