declare module "react" {
  interface CSSProperties {
    "--played"?: string;
  }
}

import { Glyph } from "./Glyph";
import type { ScreenData } from "./model";
export function Reader({
  data,
}: {
  data: Pick<
    ScreenData,
    | "lines"
    | "resume"
    | "author"
    | "cue"
    | "seconds"
    | "length"
    | "elapsed"
    | "duration"
  >;
}) {
  return (
    <>
      <header className="modeHeader">
        <button
          type="button"
          className="ib "
          data-command="back:books"
          aria-label="Close book"
          title="Close book"
        >
          <Glyph name="Down" />
        </button>
        <div
          className="choice mediaModes"
          role="group"
          aria-label="Reading and listening"
        >
          <button
            type="button"
            className="sel"
            data-command="readMode:reader"
            aria-pressed="true"
          >
            Read
          </button>
          <button
            type="button"
            data-command="readMode:listen"
            aria-pressed="false"
          >
            Listen
          </button>
        </div>
        <button
          type="button"
          className="ib "
          data-command="go:readTools"
          aria-label="Book options"
          title="Book options"
        >
          <Glyph name="Options" />
        </button>
      </header>
      <article
        className="readBody coastText moveTarget"

        data-color="Off"
      >
        <div className="readColumn vscroll" data-scroll="read:0">
          <div className="readMeasure">
            <div className="readerTitle">
              <div>
                <h1 className="mincho">
                  <span lang="ja" className="">
                    {data.resume.title}
                  </span>
                </h1>
                <p className="hint ">
                  <span lang="ja" className="">
                    {data.author}
                  </span>
                </p>
              </div>
              <button
                type="button"
                className="ib "
                data-command="markCurrent"
                aria-label="Bookmark passage"
                title="Bookmark passage"
                data-bookmark=""
                aria-pressed="false"
              >
                <Glyph name="Bookmark" />
              </button>
            </div>
            {data.lines.map((line, index) => (
              <div
                key={index}
                data-cue={index}
                className={index === data.cue ? "passage current" : "passage"}
                id={"p-" + index}
              >
                <div className="jptext">
                  <span className="jtext" lang="ja">
                    {line.map(({ word, state, ruby, prefix, punct }, i) => {
                      const token = (
                        <button
                          key={i}
                          type="button"
                          className={"token " + state}
                          data-lex={word}
                          data-where={index}
                          data-command={"look:" + word + ":" + index}
                        >
                          {ruby ? (
                            <ruby>
                              {word}
                              <rt>{ruby}</rt>
                            </ruby>
                          ) : (
                            word
                          )}
                        </button>
                      );
                      return punct || prefix ? (
                        <span key={i} className="jpBond">
                          {prefix && <span className="punct">{prefix}</span>}
                          {token}
                          {punct && <span className="punct">{punct}</span>}
                        </span>
                      ) : (
                        token
                      );
                    })}
                  </span>
                </div>
                <div className="lineTools">
                  <button
                    className="ib sm"
                    aria-label={"Study passage " + (index + 1)}
                    data-command={"study:" + index}
                  >
                    <Glyph name="Study" />
                  </button>
                  <button
                    className="ib sm solid"
                    data-command={"seekPlay:book:" + index}
                    aria-label={"Play passage " + (index + 1)}
                  >
                    <Glyph name="LinePlay" />
                  </button>
                </div>
              </div>
            ))}
            <div className="flex top2">
              <button
                type="button"
                className="btn secondary block"
                data-command="go:readEnd"
              >
                <Glyph name="Finish" />
                <span>Finish reading</span>
              </button>
            </div>
          </div>
        </div>
        <div className="readingDeck quietDock">
          <button
            type="button"
            className="ib primary solid playFab "
            data-command="play:book"
            aria-label="Play"
            title="Play"
            data-is="false"
            data-size="20"
            data-transport="book"
          >
            <Glyph name="Play" />
          </button>
          <div className="wavewrap cleanProgress">
            <div
              className="wave"
              data-wave="book"
              style={{ "--played": (100 * data.seconds) / data.length + "%" }}
            >
              <input
                type="range"
                data-scrub="book"
                aria-label="Audio position"
                aria-valuetext={data.elapsed + " of " + data.duration}
                min="0"
                max={data.length}
                step="0.01"
                defaultValue={data.seconds}
              />
            </div>
            <div className="timestamps">
              <time data-time="book">{data.elapsed}</time>
              <span className="holdLabel" data-passage-hold="book" hidden>
                Play next line
              </span>
              <time>{data.duration}</time>
            </div>
          </div>
          <button
            type="button"
            className="ib speed"
            data-command="go:playTools"
            aria-label="Playback tools and speed"
          >
            1×
          </button>
        </div>
      </article>
    </>
  );
}
