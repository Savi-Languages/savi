import LoadingLabel from "./LoadingLabel";
import { useEffect, useMemo, useState } from "react";
import { ReadingRepository } from "../lib/readingRepository";
import { loadReadingCatalog } from "../lib/episodeReadingLibrary";
import { orderedReadingEpisodes } from "../lib/episodeReading";
import { displayTitle, episodeLabel, showGroups } from "../lib/episodeDisplay";
import { langName, useAppLang } from "../lib/appLang";
import { matchesLanguage } from "../lib/languageTag";
import { goBack, navigate } from "../lib/navigation";
import { findShowKey } from "../lib/episodeRoute";
import { useLibraryRevision } from "../lib/libraryRevision";
import { useAudioSync } from "../lib/audioSyncSettings";
import { ShowShelf, type ShowSearch } from "./RelistenPage";
import { singleEpisodeId } from "../lib/showLibrary";
import { EpisodeRows } from "./EpisodeList";
import LibraryHeader from "./LibraryHeader";
import PageHeader from "./PageHeader";
import ShowArtwork from "./ShowArtwork";

/** The all-languages filter also serves saved /reading/shows links. Keep
 * full listings and the offline catalog off the paginated startup path. */
export default function ReadingShowsPage({
  showKey: knownKey,
  pendingShow,
  search,
}: {
  showKey?: string;
  pendingShow?: string;
  search: ShowSearch;
}) {
  const repository = useMemo(() => new ReadingRepository(), []),
    lang = useAppLang();
  const [catalog, setCatalog] = useState<Awaited<
    ReturnType<typeof loadReadingCatalog>
  > | null>(null);
  const [scope, setScope] = useState("all");
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const libraryRevision = useLibraryRevision();
  const sync = useAudioSync().enabled;
  const retry = () => setRevision((v) => v + 1);
  useEffect(() => {
    let alive = true;
    setError("");
    void loadReadingCatalog(repository)
      .then((r) => {
        if (alive) setCatalog(r);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
    };
  }, [repository, revision, libraryRevision, sync]);
  const showKey = useMemo(
    () =>
      knownKey ??
      (pendingShow && catalog
        ? findShowKey(catalog.episodes, pendingShow)
        : undefined),
    [knownKey, pendingShow, catalog],
  );
  const inShow = Boolean(showKey || pendingShow);
  const all = catalog?.episodes ?? [];
  const groups = showGroups(all);
  const single = singleEpisodeId(showKey);
  const showEpisodes = all.filter((e) =>
    single !== undefined ? e.id === single : groups.keyFor(e) === showKey,
  );
  const rows = orderedReadingEpisodes(
    showEpisodes.filter(
      (ep) => scope === "all" || !ep.lang || matchesLanguage(ep.lang, lang),
    ),
  );
  const first = showEpisodes[0];
  const title = first && (groups.labelFor(first) ?? displayTitle(first));
  const showScope = showEpisodes.some(
    (ep) => ep.lang && !matchesLanguage(ep.lang, lang),
  );
  const available = useMemo(
    () => catalog?.episodes.flatMap((ep) => ep.drive ?? []) ?? [],
    [catalog],
  );
  const warnings = catalog?.warnings ?? [];
  return (
    <section className={inShow ? "library-episodes" : "library-shows"}>
      {inShow ? (
        <div className="episode-heading">
          <PageHeader
            artwork={
              showKey && first && title ? (
                <ShowArtwork
                  showKey={showKey}
                  title={title}
                  captureId={first.captureId}
                />
              ) : undefined
            }
            title={title || "Episodes"}
            onBack={goBack}
            backLabel="Back to shows"
            subtitle={
              rows.length
                ? `${rows.length} ${rows.length === 1 ? "episode" : "episodes"}`
                : undefined
            }
            actions={
              (showScope || scope !== "all") && (
                <select
                  className="library-language"
                  aria-label="Episode language"
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                >
                  <option value="all">All languages</option>
                  <option value="current">{langName(lang)}</option>
                </select>
              )
            }
          />
        </div>
      ) : (
        <LibraryHeader shelf="all" />
      )}
      {(error || !!warnings.length) && (
        <div role="alert" className="reading-error">
          {error || warnings.join(" ")} <button onClick={retry}>Retry</button>
        </div>
      )}
      {!catalog && !error && (
        <p role="status">
          <LoadingLabel>Loading your shows…</LoadingLabel>
        </p>
      )}
      {!inShow && catalog && (
        <ShowShelf
          shows={catalog.shows ?? []}
          search={search}
          onOpen={(key) => {
            setScope("all");
            navigate({ page: "reading", shows: true, showKey: key });
          }}
        />
      )}
      {inShow && rows.length > 0 && (
        <EpisodeRows
          key={JSON.stringify([showKey, scope, lang])}
          rows={rows}
          label={episodeLabel}
          showKey={showKey}
          remote={catalog?.remote ?? []}
          available={available}
          onDeleted={(removed) =>
            setCatalog(
              (prev) =>
                prev && {
                  ...prev,
                  episodes: prev.episodes.filter((ep) => ep !== removed),
                },
            )
          }
        />
      )}
      {catalog &&
        !(inShow ? rows : all).length &&
        !error &&
        !warnings.length && (
          <p className="center-state">
            {scope === "current" && inShow
              ? "No titles in this language. Try All languages."
              : inShow
                ? "This show has no saved episodes."
                : "Capture a show on a computer or connect Drive in Settings."}
          </p>
        )}
    </section>
  );
}
