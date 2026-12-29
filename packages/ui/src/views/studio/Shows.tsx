import SearchField from "../SearchField";
import ShowCard from "../ShowCard";
import { StudioPageHeading } from "../../coast/studio/PageHeading";
import { useContext } from "react";
import LibraryShelves from "../LibraryShelves";
import { StudioCommand } from "./commands";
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
  const command = useContext(StudioCommand);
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
          <StudioPageHeading title="Library">
            <div className="flex">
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
          </StudioPageHeading>
          <LibraryShelves
            className="choice shelftabs"
            value={books ? "books" : "shows"}
            onChange={(shelf) => command("shelf:" + shelf)}
          />
          {!empty && (
            <div className="flex shelfFind">
              <SearchField
                className="search"
                icon={<Glyph name="Search" />}
                input={{
                  "aria-label": books
                    ? "Search reading library"
                    : "Find a show or episode",
                  "data-key": "$showSearch",
                  value: onQuery ? query : undefined,
                  onChange: onQuery
                    ? (e) => onQuery(e.target.value)
                    : undefined,
                  placeholder: books
                    ? "Search books and authors"
                    : "Find a show or episode",
                  autoComplete: "off",
                  spellCheck: false,
                }}
              >
                <button
                  type="button"
                  className="ib clearInput"
                  data-command="clear:$showSearch"
                  aria-label="Clear search"
                  title="Clear search"
                >
                  <Glyph name="Clear" />
                </button>
              </SearchField>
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
                  <ShowCard
                    key={show.id}
                    studio
                    title={show.name}
                    lang={show.lang ?? "ja"}
                    description={show.description}
                    progress={show.progress}
                    command={"selectSeries:" + show.id}
                    artwork={
                      <span className="art showArt" aria-hidden="true">
                        {show.cover ?? <Glyph name={show.image} />}
                      </span>
                    }
                  />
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
