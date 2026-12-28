import Icon from "../Icon";
import { Glyph } from "../../coast/studio/Glyph";
import type { ScreenData } from "../../coast/studio/model";
export function Shows({
  data,
  tools,
  tail,
  books = false,
  empty = false,
  details = false,
  query = "",
  onQuery,
}: {
  books?: boolean;
  empty?: boolean;
  details?: boolean;
  tools?: import("react").ReactNode;
  tail?: import("react").ReactNode;
  query?: string;
  onQuery?: (value: string) => void;
  data: Pick<ScreenData, "shows">;
}) {
  return (
    <>
      <div className="scroll" data-scroll="page:shows">
        <div className="page moveTarget libraryPage showsHome">
          {empty && (
            <button
              type="button"
              aria-label="Back to Home"
              className="empty-shelf-back"
              data-command="empty-home"
            >
              <Icon name="back" size={20} />
            </button>
          )}
          <header className="pagehead ">
            <div className="titlepair">
              <h1>Library</h1>
              <div className="flex ">
                {tools}
                <button
                  type="button"
                  className="ib soft"
                  data-command="go:offline"
                  aria-label="Downloads"
                  title="Downloads"
                >
                  <Glyph name="Download" />
                </button>
                <button
                  type="button"
                  className="ib primary"
                  data-command="go:add"
                  aria-label="Import"
                  title="Import"
                >
                  <Glyph name="Import" />
                </button>
              </div>
            </div>
          </header>
          <div className="choice shelftabs" role="group" aria-label="Library">
            <button
              type="button"
              className={books ? undefined : "sel"}
              data-command="shelf:shows"
              aria-pressed={!books}
            >
              Shows
            </button>
            <button
              type="button"
              className={books ? "sel" : undefined}
              data-command="shelf:books"
              aria-pressed={books}
            >
              Books
            </button>
          </div>
          {!empty && (
            <div className="flex shelfFind">
              <div className="search ">
                <Glyph name="Search" />
                <input
                  type="search"
                  aria-label={
                    books ? "Search reading library" : "Find a show or episode"
                  }
                  data-key="$showSearch"
                  value={onQuery ? query : undefined}
                  onChange={
                    onQuery ? (e) => onQuery(e.target.value) : undefined
                  }
                  placeholder={
                    books
                      ? "Search books and authors"
                      : "Find a show or episode"
                  }
                  autoComplete="off"
                  spellCheck="false"
                />
                <button
                  type="button"
                  className="ib clearInput"
                  data-command="clear:$showSearch"
                  aria-label="Clear search"
                  title="Clear search"
                >
                  <Glyph name="Clear" />
                </button>
              </div>
              <button
                type="button"
                className="ib soft"
                data-command={books ? "bookOptions" : "go:showOptions"}
                aria-expanded={books ? details : undefined}
                aria-label={books ? "Book display" : "Show options"}
                title={books ? "Book display" : "Show options"}
              >
                <Glyph name="Settings" />
              </button>
            </div>
          )}
          {books ? (
            <slot />
          ) : (
            <div className="results showResults">
              <div className="showGrid">
                {data.shows.map((show) => (
                  <button
                    key={show.id}
                    type="button"
                    className="showCard"
                    data-command={"selectSeries:" + show.id}
                  >
                    <span className="art showArt" aria-hidden="true">
                      {show.cover ?? <Glyph name={show.image} />}
                    </span>
                    <span className="showText">
                      <strong>
                        <span lang={show.lang ?? "ja"}>{show.name}</span>
                      </strong>
                      <small>{show.description}</small>
                      {show.progress && (
                        <small className="seriesPlace">{show.progress}</small>
                      )}
                    </span>
                    <Glyph name="Step" />
                  </button>
                ))}
              </div>
              {tail}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
