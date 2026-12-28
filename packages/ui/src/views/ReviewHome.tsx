import { useShowLibrary } from "../lib/showLibrary";
import { showOf } from "../lib/episodeDisplay";
import LoadMore from "./LoadMore";
import ShowArtwork from "./ShowArtwork";
import { usePageSnapshot } from "../lib/usePageSnapshot";
import Icon from "./Icon";
import SubtitlePreferences from "./SubtitlePreferences";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../lib/instances";
import { reviewShelfUrl, type ShelfPage } from "../lib/reviewEpisodeShelf";
import { watchReviewRequest } from "../lib/watchReview";
import { Glyph } from "../coast/studio/Glyph";
import ReadingDialog from "./ReadingDialog";
import "../coast/review-home.css";

export default function ReviewHome({
  children,
  cardPreferences,
  start,
  episodes,
  downloadReviews,
  chooseShow,
  disabled,
  below,
  lang,
  mode,
  back,
}: {
  children: ReactNode;
  cardPreferences?: (close: () => void) => ReactNode;
  start: () => void;
  episodes?: ReactNode;
  downloadReviews?: () => void;
  chooseShow?: (name: string) => void;
  disabled: boolean;
  below?: ReactNode | ((onSaved: () => void) => ReactNode);
  lang: string;
  mode: "comprehension" | "production";
  back?: () => void;
}) {
  const [subtitles, setSubtitles] = useState(false);
  const [cards, setCards] = useState(false);
  const [options, setOptions] = useState(false);
  const [revision, refresh] = useState(0);
  const [due, setDue] = usePageSnapshot<number | undefined>(
    "home-due:" + lang + ":" + mode,
    undefined,
  );

  const [search, setSearch] = useState<string>();
  const [shelf, setShelf] = usePageSnapshot<
    Pick<ShelfPage, "shows" | "showCounts">
  >("home-shows:" + lang + ":" + (search ?? ""), {});
  useEffect(() => {
    let active = true;

    void api
      .getReviewOverview(lang, mode)
      .then((r) => {
        if (active) setDue(r.backlogSize);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [lang, mode, revision]);
  useEffect(() => {
    if (!chooseShow) return;
    const ctl = new AbortController();
    const timer = setTimeout(
      () => {
        void watchReviewRequest<ShelfPage>(
          reviewShelfUrl({
            lang,
            all: true,
            shows: true,
            q: search ?? "",
            limit: 8,
          }),
          "GET",
          undefined,
          ctl.signal,
        )
          .then((page) => {
            if (!ctl.signal.aborted) setShelf(page);
          })
          .catch(() => {
            if (!ctl.signal.aborted) setShelf({});
          });
      },
      search ? 220 : 0,
    );
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [lang, search, !!chooseShow, revision]);
  const library = useShowLibrary();
  const [visible, setVisible] = useState(12);
  useEffect(() => setVisible(12), [lang, search]);
  const sources = new Map<string, (typeof library.episodes)[number]>();
  const filter = search?.trim().toLocaleLowerCase();
  if (episodes && lang === "ja") {
    for (const ep of library.episodes) {
      const name = showOf(ep) ?? "Other watching";
      if (!filter || name.toLocaleLowerCase().includes(filter))
        sources.set(name, ep);
    }
  }
  const counts = new Map(shelf.showCounts?.map((c) => [c.name, c]));
  const shows = [...new Set([...(shelf.shows ?? []), ...sources.keys()])].sort(
    (a, b) => (counts.get(b)?.due ?? 0) - (counts.get(a)?.due ?? 0),
  );
  return (
    <section className="review-home" data-coast-studio="">
      <header>
        {back && (
          <button aria-label="Back" onClick={back}>
            <Glyph name="Down" />
          </button>
        )}
        <h1>Review</h1>
        <button aria-label="Review options" onClick={() => setOptions(true)}>
          <Glyph name="Settings" />
        </button>
      </header>
      <div className="review-banner">
        <div>
          <small>All words</small>
          <p>
            {Number.isFinite(due) ? (
              <>
                <strong>{due}</strong> in word backlog
              </>
            ) : (
              "Mixed practice"
            )}
          </p>
        </div>
        <div className="deck-art" aria-hidden="true">
          <i />
          <i />
          <i aria-hidden="true">{lang === "ja" ? "海" : lang.toUpperCase()}</i>
        </div>
        <button onClick={start} disabled={disabled}>
          Start review <Glyph name="Next" />
        </button>
      </div>
      {episodes && (
        <>
          <header>
            <h2>By show</h2>
            <button
              aria-label="Find a show"
              onClick={() => setSearch(search === undefined ? "" : undefined)}
            >
              <Glyph name="Find" />
            </button>
          </header>
          {search !== undefined && (
            <input
              type="search"
              autoFocus
              aria-label="Search shows"
              placeholder="Find a show"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          )}
          {shows.slice(0, visible).map((name) => {
            const ep = sources.get(name);
            const count = counts.get(name);
            return (
              <button
                className="review-series"
                aria-label={name}
                key={name}
                onClick={() => chooseShow?.(name)}
              >
                <span>
                  <ShowArtwork
                    coast
                    showKey={ep?.showId?.trim() || name}
                    captureId={ep?.captureId}
                    title={name}
                  />
                </span>
                <strong>
                  {name}
                  {count && (
                    <small>
                      {count.episodes}{" "}
                      {count.episodes === 1 ? "episode" : "episodes"}
                    </small>
                  )}
                </strong>
                {count && (
                  <small className="series-total">{count.due} due</small>
                )}
                <Glyph name="Step" />
              </button>
            );
          })}
          {shows.length > visible && (
            <LoadMore count={visible} load={() => setVisible((n) => n + 12)} />
          )}
          {!shows.length && episodes}
        </>
      )}
      {below && (
        <>
          <h2>Build your vocabulary</h2>
          {typeof below === "function"
            ? below(() => refresh((n) => n + 1))
            : below}
        </>
      )}
      {!!shows.length && episodes}
      {cards && cardPreferences?.(() => setCards(false))}
      {options && !subtitles && !cards && (
        <ReadingDialog
          title="Review options"
          heading="Review settings"
          footer={
            <button
              className="coast-sheet-done"
              onClick={() => setOptions(false)}
            >
              <Icon name="check" size={18} />
              Done
            </button>
          }
          onClose={() => setOptions(false)}
        >
          <div className="review-options-body">
            {children}
            {cardPreferences && (
              <button
                className="coast-sheet-row"
                onClick={() => setCards(true)}
              >
                <Icon name="sliders" size={20} />
                <span>Card display</span>
              </button>
            )}
            <details>
              <summary className="coast-sheet-row">
                <Icon name="stats" size={20} />
                <span>Estimated recall</span>
              </summary>
              <p>
                Estimated recall is the chance you’ll remember a word right now.
                It changes with time and your answers. A new word may have no
                estimate yet.
              </p>
            </details>
            <button
              className="coast-sheet-row"
              onClick={() => setSubtitles(true)}
            >
              <Icon name="captions" size={20} />
              <span>Words from subtitles</span>
            </button>
          </div>
        </ReadingDialog>
      )}
      {subtitles && (
        <ReadingDialog
          title="Words from subtitles"
          onClose={() => setSubtitles(false)}
        >
          <SubtitlePreferences
            lang={lang}
            downloadReviews={
              downloadReviews &&
              (() => {
                setSubtitles(false);
                setOptions(false);
                downloadReviews();
              })
            }
          />
        </ReadingDialog>
      )}
    </section>
  );
}
