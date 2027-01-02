import { useEffect, type ReactNode } from "react";
import Wordmark from "../brand/Wordmark";
import Icon from "../views/Icon";
import EntryScene from "./EntryScene";
import "../coast/studio/fonts.css";
import "./entry.css";

// A native sheet or the keyboard gets the first opportunity to handle Back.
export function useEntryBack(back?: () => void) {
  useEffect(() => {
    if (!back) return;
    const handle = (event: Event) => {
      if (event.defaultPrevented || document.querySelector("dialog[open]"))
        return;
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      event.preventDefault();
      back();
    };
    window.addEventListener("savi:native-back", handle);
    window.addEventListener("keydown", handle);
    return () => {
      window.removeEventListener("savi:native-back", handle);
      window.removeEventListener("keydown", handle);
    };
  }, [back]);
}

export default function EntryFrame({
  children,
  back,
  busy,
}: {
  children: ReactNode;
  back?: () => void;
  busy?: boolean;
}) {
  return (
    <div className="auth entry">
      <div className="entry-panel">
        <div className="entry-landscape" aria-hidden="true">
          <EntryScene />
          <strong>
            <Wordmark />
          </strong>
        </div>
        <div className="entry-content">
          <header className="entry-top">
            {back && (
              <button
                type="button"
                className="story-round"
                aria-label="Back"
                onClick={back}
                disabled={busy}
              >
                <Icon name="back" size={20} />
              </button>
            )}
            <Wordmark />
          </header>
          <main>{children}</main>
        </div>
      </div>
    </div>
  );
}
