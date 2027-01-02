import CoastInlet from "./CoastInlet";
import LoadingLabel from "./LoadingLabel";
import { TitleAndDescription } from "./TitleAndDescription";
import { usePageSnapshot } from "../lib/usePageSnapshot";
import ShowArtwork from "./ShowArtwork";
import BookCover from "./BookCover";
import { useEffect, useState } from "react";
import { episodeCache } from "../lib/instances";
import { loadReadingCatalog } from "../lib/episodeReadingLibrary";
import {
  readingAccountScope,
  type ReadingRepository,
} from "../lib/readingRepository";
import { driveLibraryEpisode, type LibraryEpisode } from "../lib/driveLibrary";
import { nativeEpisodeDownloads } from "../lib/episodeDownloads";
import { bumpLibrary, useLibraryRevision } from "../lib/libraryRevision";
import type { ReadingSummary } from "../lib/reading";
import { goBack, navigate, sharedPageOrigin } from "../lib/navigation";
import { cleanTitle, displayTitle } from "../lib/episodeDisplay";
import { matchesLanguage } from "../lib/languageTag";
import { useAppLang } from "../lib/appLang";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";
import type { LocalReadingAudio } from "./ReadingAudioStatus";
import "../coast/downloads.css";
type Entry = {
  id: string;
  title: string;
  copy: boolean;
  open: () => void;
  ep?: LibraryEpisode;
  update?: LibraryEpisode;
};
async function recordings(repo: ReadingRepository) {
  const native = nativeEpisodeDownloads();
  const [catalog, local, saved] = await Promise.all([
    loadReadingCatalog(repo),
    episodeCache.listDownloadedSummaries(),
    native?.list?.() ?? Promise.resolve([]),
  ]);
  const entries: Entry[] = [];
  function add(ep: LibraryEpisode, copy: boolean, update?: LibraryEpisode) {
    entries.push({
      ep,
      id: ep.source + ":" + (ep.captureId || ep.id),
      title:
        cleanTitle(ep.title).replace(/^S\d+E\d+\s*[-–—:·]\s*/i, "") ||
        displayTitle(ep),
      copy,
      update,
      open: () => navigate({ page: "relisten", episode: ep, view: "player" }),
    });
  }
  for (const ep of local) add({ ...ep, source: "daemon" }, true);
  const drive = new Map(catalog.remote.map((ep) => [ep.captureId, ep]));
  for (const item of saved) {
    const live = drive.get(item.captureId);
    const newer =
      live &&
      ((live.audioRevision && live.audioRevision !== item.audioRevision) ||
        (live.sidecarRevision &&
          live.sidecarRevision !== item.sidecarRevision));
    add(
      driveLibraryEpisode(item),
      true,
      newer ? driveLibraryEpisode(live) : undefined,
    );
    drive.delete(item.captureId);
  }
  return { entries, warnings: catalog.warnings };
}
export default function Downloads({
  books,
  local,
  repository,
  problem,
  loading,
}: {
  books: ReadingSummary[];
  local: LocalReadingAudio;
  repository: ReadingRepository;
  problem: string;
  loading: boolean;
}) {
  const revision = useLibraryRevision();
  const [list, setList] = usePageSnapshot<
    Awaited<ReturnType<typeof recordings>> | undefined
  >("downloads", undefined);
  const [error, fail] = useState("");
  const [selected, select] = useState<Entry>();
  const [busy, lock] = useState("");
  const lang = useAppLang();
  const host = nativeEpisodeDownloads();
  useEffect(() => {
    let active = true;

    fail("");
    void recordings(repository).then(
      (result) => {
        if (active) setList(result);
      },
      () => {
        if (active) fail("Could not check saved recordings.");
      },
    );
    return () => {
      active = false;
    };
  }, [repository, revision]);
  const entries = (list?.entries ?? []).filter(
    (e) => !e.ep?.lang || matchesLanguage(e.ep.lang, lang),
  );
  for (const b of books) {
    if (b.source || !matchesLanguage(b.lang, lang)) continue;
    const copy = typeof local !== "string" && local.has(b.id);
    entries.unshift({
      id: b.id,
      title: b.title,
      copy,
      open: () => navigate({ page: "reading", bookId: b.id }),
    });
  }
  const count = entries.filter((e) => e.copy).length;
  const shown = entries.filter((e) => e.copy);
  async function change(item: Entry, remove = false) {
    const ep = remove ? item.ep : (item.update ?? item.ep);
    if (!ep || busy) return;
    lock(item.id);
    fail("");
    select(undefined);
    try {
      if (readingAccountScope() !== repository.scope) throw Error();
      if (ep.source === "drive") {
        if (!host) throw Error();
        if (remove) await host.remove(ep);
        else await host.download(ep);
      } else if (remove) await episodeCache.removeDownload(ep.id);
      else await episodeCache.downloadEpisode(ep.id);
      bumpLibrary();
    } catch {
      fail(
        remove
          ? "Could not remove this download."
          : "Could not save this recording. Check the connection and retry.",
      );
    } finally {
      lock("");
    }
  }
  const back = sharedPageOrigin()?.label ?? "Library";
  const pending =
    (loading && !list) ||
    (!list && !error) ||
    (books.some((b) => !b.source) && local === "checking");
  return (
    <section className="download-page" aria-label="Downloads">
      <button aria-label={"Back to " + back} onClick={goBack}>
        <Icon name="back" size={18} />
        {back}
      </button>
      <h1>Downloads</h1>
      <div className="download-info inlet-panel" role="status">
        <CoastInlet subject="cloud" />
        <span>On this device</span>
        <strong>
          {pending ? (
            <LoadingLabel>Checking downloads…</LoadingLabel>
          ) : count === 1 ? (
            "1 local copy"
          ) : (
            count + " local copies"
          )}
        </strong>
      </div>
      {list?.warnings.map((w) => (
        <p key={w} role="status">
          {w}
        </p>
      ))}
      {(problem || error || local === "error") && (
        <p role="alert">
          {problem || error || "Could not check book audio."}
          <button onClick={bumpLibrary}>Retry recordings</button>
        </p>
      )}
      {shown.map((item) => {
        const canSave =
          item.ep &&
          (item.ep.source === "drive" ? !!host : episodeCache.available);
        return (
          <article key={item.id}>
            <button
              className="download-main"
              onClick={item.open}
              disabled={!!busy}
            >
              <span className="download-cover" data-coast-art="">
                {item.ep ? (
                  <ShowArtwork
                    coast
                    showKey={item.ep.showId || item.ep.show || ""}
                    title={item.ep.show || item.title}
                    captureId={item.ep.captureId}
                  />
                ) : (
                  <BookCover title={item.title} />
                )}
              </span>
              <TitleAndDescription
                title={item.title}
                description={
                  item.update
                    ? "Update available"
                    : item.copy
                      ? "On device"
                      : item.ep
                        ? "In library"
                        : "No local audio"
                }
              />
              <Icon name="forward" size={17} />
            </button>
            {canSave && (!item.copy || item.update) && (
              <button disabled={!!busy} onClick={() => void change(item)}>
                {busy === item.id
                  ? "Saving…"
                  : item.update
                    ? "Update copy"
                    : "Download audio"}
              </button>
            )}
            {item.copy && canSave && (
              <button
                className="download-remove"
                disabled={!!busy}
                onClick={() => select(item)}
              >
                Remove download
              </button>
            )}
          </article>
        );
      })}
      {!pending && !shown.length && !error && (
        <p role="status">
          No downloads yet. Download audio from an episode to listen offline.
        </p>
      )}
      {selected && (
        <ReadingDialog
          title="Remove download?"
          onClose={() => select(undefined)}
          footer={
            <button
              className="coast-sheet-done"
              onClick={() => void change(selected, true)}
            >
              Remove download
            </button>
          }
        >
          <p>
            Remove the local copy of {selected.title}? The original recording
            and your saved passages stay in your library.
          </p>
          <button onClick={() => select(undefined)}>Cancel</button>
        </ReadingDialog>
      )}
    </section>
  );
}
