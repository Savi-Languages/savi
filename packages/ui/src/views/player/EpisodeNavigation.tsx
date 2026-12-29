import Icon from "../Icon";
type Step = { label: string; open(): void };
export interface EpisodeNavigationState {
  position: number;
  total: number;
  previous?: Step;
  next?: Step;
}
function EpisodeStep({ back = false, step }: { back?: boolean; step?: Step }) {
  const label = back ? "Previous" : "Next";
  return (
    <button
      type="button"
      className="icon-btn episode-step"
      aria-label={
        step
          ? `${label} episode: ${step.label}`
          : back
            ? "No previous episode"
            : "No next episode"
      }
      title={
        step
          ? `${label}: ${step.label}`
          : back
            ? "First episode"
            : "Latest episode"
      }
      disabled={!step}
      onClick={step?.open}
    >
      <Icon name={back ? "chevron-left" : "chevron-right"} size={24} />
    </button>
  );
}

export function EpisodeNavigation({
  position,
  total,
  previous,
  next,
}: EpisodeNavigationState) {
  return (
    <nav className="reader-episodes" aria-label="Episodes">
      <EpisodeStep back step={previous} />
      <span className="episode-position">
        Episode {position} of {total}
      </span>
      <EpisodeStep step={next} />
    </nav>
  );
}
