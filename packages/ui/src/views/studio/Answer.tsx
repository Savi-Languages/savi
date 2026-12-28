import KanjiCard from "../KanjiCard";
import { Glyph } from "../../coast/studio/Glyph";
import type { ScreenData } from "../../coast/studio/model";
export function Answer({
  data,
  lang = "ja",
  canUndo = false,
  canPlay = true,
  extra,
  grades,
  front,
}: {
  lang?: string;
  canUndo?: boolean;
  canPlay?: boolean;
  extra?: import("react").ReactNode;
  grades?: import("react").ReactNode;
  front?: import("react").ReactNode;
  data: Pick<ScreenData, "card">;
}) {
  return (
    <>
      <section className={front ? "sessionStage" : "sessionStage answered"}>
        <div className="sessionHead">
          <div>
            <button
              type="button"
              className="ib "
              data-command="leaveReview"
              aria-label="End session"
              title="End session"
            >
              <Glyph name="Close" />
            </button>
          </div>
          <div className="sessionCount">
            <p className="hint ">{data.card.position}</p>
            <span
              className="meter thin"
              role="progressbar"
              aria-label="Session progress"
              aria-valuenow={data.card.progress}
            >
              <i style={{ width: data.card.progress + "%" }}></i>
            </span>
          </div>
          <div>
            <button
              type="button"
              className="ib "
              data-command="undoRating"
              aria-label="Undo last rating"
              title="Undo rating"
              disabled={!canUndo}
            >
              <Glyph name="Undo" />
            </button>
            <button
              type="button"
              className="ib "
              data-command="go:cardSettings"
              aria-label="Card display"
              title="Card display"
            >
              <Glyph name="Settings" />
            </button>
          </div>
        </div>
        <div className="vscroll" data-scroll="card:answer">
          {front ?? (
            <div className="questionBody moveTarget">
              <div className="questionFace">
                <div className="answerTerm">
                  <h1 lang={lang} className="">
                    {data.card.term}
                  </h1>
                  <button
                    type="button"
                    className="ib secondary"
                    disabled={!canPlay}
                    data-command="clip:w17"
                    aria-label="Play word"
                    title="Play word"
                  >
                    <Glyph name="Speaker" />
                  </button>
                </div>
                <span lang="ja" className="cardYomi">
                  {data.card.reading}
                </span>
                <div className="answerDef" aria-label="Dictionary definition">
                  <h2 className="gloss">{data.card.meaning}</h2>
                  <p role="status" className="hint moreSense">
                    {data.card.sense}
                  </p>
                </div>
              </div>
              <div className="revealExtra">
                {extra !== undefined ? (
                  extra
                ) : (
                  <section className="coast-kanji-grid">
                    <h3>Kanji</h3>
                    <KanjiCard
                      kanji={data.card.term}
                      on={data.card.on ? [data.card.on] : []}
                      kun={data.card.reading ? [data.card.reading] : []}
                      communityStory={data.card.hint}
                    />
                  </section>
                )}
              </div>
            </div>
          )}
        </div>
        <div className="rateFoot">
          {!front && (
            <button
              type="button"
              className="btn cardMore secondary block"
              data-command="go:cardDetails"
            >
              <Glyph name="Details" />
              <span>Card details</span>
            </button>
          )}
          {grades ?? (
            <div className="rateKeys" aria-label="Did you remember?">
              <button
                type="button"
                className="rateKey rating1"
                data-command="rate:1"
              >
                <strong>Forgot</strong>
                <small>{data.card.again}</small>
              </button>
              <button
                type="button"
                className="rateKey rating3"
                data-command="rate:3"
              >
                <strong>Remembered</strong>
                <small>{data.card.good}</small>
              </button>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
