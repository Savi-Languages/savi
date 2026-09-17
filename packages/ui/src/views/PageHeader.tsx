import type { ReactNode } from "react";

interface Props {
  title: string;
  subtitle?: string;
  /** Let the subtitle wrap instead of truncating.
   *
   *  Off by default: most subtitles are a short standing label and one clean
   *  line looks better than a ragged two. A scene's GOAL is a sentence the
   *  learner is working towards, and half of it — "…to open the account a…" —
   *  is not a goal. */
  wrapSubtitle?: boolean;
  /** Shown when set — the shell has no global back button, so drill-down
   *  pages inside the shell bring their own. */
  onBack?: () => void;
  actions?: ReactNode;
}

/** The header every in-shell page uses, so they line up with each other.
 *  Full-bleed episode views keep their own `.topbar` from styles.css. */
export default function PageHeader({
  title,
  subtitle,
  wrapSubtitle,
  onBack,
  actions,
}: Props) {
  return (
    <header className="flex items-center gap-3">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className={
            "-ml-2 flex h-10 w-10 items-center justify-center rounded-[10px] " +
            "text-2xl leading-none text-muted hover:bg-surface-2 " +
            "hover:text-text"
          }
        >
          ‹
        </button>
      )}
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-xl font-semibold tracking-tight">{title}</h1>
        {/* Wraps rather than truncates: a subtitle is a whole sentence, and on
            a phone the actions leave it too little room to survive one line —
            Media's read "Simulate a TV show's gain b…". */}
        {subtitle && <p className="text-sm text-muted">{subtitle}</p>}
      </div>
      {actions}
    </header>
  );
}
