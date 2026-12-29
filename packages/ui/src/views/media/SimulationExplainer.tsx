import Icon from "../Icon";

/** What "simulate" means, in the user's terms.
 *
 *  Inline disclosure rather than a modal or a `title=` tooltip: the house rule
 *  is no modals (see SimulationRow), a native tooltip is unreachable on touch,
 *  and this is several sentences of genuine explanation rather than a label.
 *
 *  The claims here are the ones docs/learning/show-simulation.md and
 *  simulate.rs support — a day-by-day FSRS run over actual episode subtitles
 *  against a reviews-only counterfactual. It says "predicts" and names its
 *  assumptions, because the numbers are a forecast about a deck that is still
 *  moving, and overselling them is the sort of ease-of-effort claim the brand
 *  deliberately avoids. */
// Exported for direct render-testing (SV-48) — MediaPage itself needs
// several network mocks (listSimulations, engagementStats, the poster
// round-trip) just to reach the point where this renders, and the copy fix
// under test doesn't depend on any of that.
export function SimulationExplainer({
  mediaType,
}: {
  mediaType: "tv" | "movie";
}) {
  const isMovie = mediaType === "movie";
  const unit = isMovie ? "film" : "season";
  const sourceWord = isMovie ? "the film's" : "the season's";
  const taughtBy = isMovie
    ? "words the film taught you"
    : "words the show taught you";
  const segmentPhrase = isMovie ? "scene by scene" : "episode by episode";
  return (
    <section id="media-explainer">
      <p>
        Soak compares two possible routines, one with watching and one with
        reviews alone.
      </p>
      <ul>
        <li className="coast-sheet-row">
          <Icon name="stats" />
          <span>
            Words gained per hour
            <small>
              Additional words predicted to last about two months per hour of
              screen time.
            </small>
          </span>
        </li>
        <li className="coast-sheet-row">
          <Icon name="book" />
          <span>
            Words known
            <small>
              The share of the dialogue you could follow today without help.
            </small>
          </span>
        </li>
        <li className="coast-sheet-row">
          <Icon name="headphones" />
          <span>
            Speaking pace
            <small>Words per minute compared with your usual pace.</small>
          </span>
        </li>
        <li className="coast-sheet-row">
          <Icon name="cards" />
          <span>
            New words
            <small>
              Expected additions to your review queue from watching.
            </small>
          </span>
        </li>
      </ul>
      <details>
        <summary>Forecast assumptions and subtitle sources</summary>
        <p>
          Ask “what would this {unit} actually teach me?” Soak fetches{" "}
          {sourceWord} real subtitles and checks your vocabulary,
          {segmentPhrase}.
        </p>
        <p>
          Your review schedule, viewing time and current vocabulary affect the
          estimate. Running the same review model twice isolates {taughtBy}.
        </p>
        <p>
          We flag when a {unit} talks faster than you have comfortably followed
          before. The queue estimate counts new words the{" "}
          {isMovie ? "film" : "show"} would put into review.
        </p>
        <p>
          To get subtitles from OpenSubtitles, a {unit} needs an API key in
          Settings. You can upload subtitles for{" "}
          {isMovie ? "a film" : "episodes"} it does not carry.
        </p>
      </details>
    </section>
  );
}
