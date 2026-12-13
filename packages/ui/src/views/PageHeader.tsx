import type { ReactNode } from "react";
import Icon from "./Icon";

interface Props {
  title: string;
  subtitle?: string;
  artwork?: ReactNode;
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
  artwork,
  onBack,
  backLabel = "Back",
  backDisabled,
  actions,
}: Props) {
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div
        className={
          "flex max-w-full min-w-0 flex-[1_1_min-content] items-center gap-3"
        }
      >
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
        {artwork}
        <div className="min-w-0 flex-1">
          <h1
            className={
              "text-balance break-words text-2xl leading-tight font-semibold " +
              "tracking-tight md:text-3xl"
            }
          >
            {title}
          </h1>
          {subtitle && (
            <p className="text-sm text-muted text-pretty">{subtitle}</p>
          )}
        </div>
      </div>
      {actions}
    </header>
  );
}
