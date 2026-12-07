import type { ReactNode } from "react";
import Icon from "./Icon";

interface Props {
  title: string;
  subtitle?: string;
  /** Shown when set — the shell has no global back button, so drill-down
   *  pages inside the shell bring their own. */
  onBack?: () => void;
  backLabel?: string;
  backDisabled?: boolean;
  actions?: ReactNode;
}

/** The header every in-shell page uses, so they line up with each other.
 *  Full-bleed episode views keep their own `.topbar` from styles.css. */
export default function PageHeader({
  title,
  subtitle,
  onBack,
  backLabel = "Back",
  backDisabled,
  actions,
}: Props) {
  return (
    <header className="flex items-center gap-3">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          aria-label={backLabel}
          disabled={backDisabled}
          className={
            "-ml-2 flex h-12 w-12 shrink-0 items-center justify-center " +
            "rounded-[10px] " +
            "text-2xl leading-none text-muted hover:bg-surface-2 " +
            "hover:text-text"
          }
        >
          <Icon name="back" size={22} />
        </button>
      )}
      <div className="min-w-0 flex-1">
        <h1
          className={
            "text-balance break-words text-2xl leading-tight font-semibold " +
            "tracking-tight md:text-3xl"
          }
        >
          {title}
        </h1>
        {/* Wraps rather than truncates: a subtitle is a whole sentence, and on
            a phone the actions leave it too little room to survive one line —
            Media's read "Simulate a TV show's gain b…". */}
        {subtitle && (
          <p className="text-sm text-muted text-pretty">{subtitle}</p>
        )}
      </div>
      {actions}
    </header>
  );
}
