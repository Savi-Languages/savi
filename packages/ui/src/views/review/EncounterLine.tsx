import { LoadingMark } from "../LoadingLabel";
import { splitAroundSurface } from "../../lib/encounterLine";

export function EncounterLine({
  lang,
  playable,
  line,
  surface,
  onPlay,
  loading,
  failed,
}: {
  playable: boolean;
  lang: string;
  line: string;
  surface: string;
  onPlay(): void;
  loading?: boolean;
  failed: boolean;
}) {
  const split = splitAroundSurface(line, surface);
  return (
    <p className="review-context-line">
      <span lang={lang}>
        {split ? (
          <>
            {split[0]}
            <strong className="review-context-surface">{split[1]}</strong>
            {split[2]}
          </>
        ) : (
          line
        )}
      </span>
      {playable && (
        <ReplayButton
          onPlay={onPlay}
          label={failed ? "Retry line audio" : "Play this line (o)"}
          loading={loading}
        />
      )}
      {failed && (
        <span className="review-audio-status" role="status">
          Audio unavailable. Tap play to retry.
        </span>
      )}
    </p>
  );
}

export function ReplayButton({
  onPlay,
  label,
  loading,
}: {
  /** Speaking is the caller's job — every play is also an ENCOUNTER, and this
   *  button must not be able to make a sound without recording one. */
  onPlay(): void;
  /** Tooltip; the line's button names its own hotkey, since `o` is otherwise
   *  undiscoverable next to the word's `p`. */
  label: string;
  /** Fetching the real clip. Real audio costs three range requests on a cold
   *  episode, which is long enough that a button doing nothing visible reads as
   *  broken — and the learner presses it again, which records a second
   *  encounter for a sentence they have not heard yet. */
  loading?: boolean;
}) {
  return (
    <button
      type="button"
      className={loading ? "review-replay is-loading" : "review-replay"}
      aria-label={loading ? `${label} — loading` : label}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        if (!loading) onPlay();
      }}
    >
      {loading ? (
        <LoadingMark />
      ) : (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M11 5 6 9H3v6h3l5 4z" />
          <path d="M15.5 8.5a5 5 0 0 1 0 7" />
          <path d="M18.5 5.5a9 9 0 0 1 0 13" />
        </svg>
      )}
    </button>
  );
}
