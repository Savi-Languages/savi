import ReviewView from "./ReviewView";

/** Review (SV-22 shell + SV-20 reviewer).
 *
 *  ReviewView keeps its own phase state — setup, cards, summary — so the page
 *  is a thin mount rather than a wrapper that would have to duplicate it. The
 *  backlog curve lives inside the setup phase, where the decision to start a
 *  session is actually made. */
export default function ReviewPage() {
  return <ReviewView embedded />;
}
