import { TitleAndDescription } from "./TitleAndDescription";
import OfflineMix from "./OfflineMix";
import { usePageSnapshot } from "../lib/usePageSnapshot";
import ShowArtwork from "./ShowArtwork";
import BookCover from "./BookCover";
import { useEffect, useMemo, useState } from "react";
import { Glyph } from "../coast/studio/Glyph";
import { episodeCache } from "../lib/instances";
import { loadReadingCatalog } from "../lib/episodeReadingLibrary";
import {
  readingAccountScope,
  type ReadingRepository,
} from "../lib/readingRepository";
import type { LibraryEpisode } from "../lib/driveLibrary";
import { downloadChoices } from "../lib/downloadChoices";
import ChoiceGroup from "../coast/ChoiceGroup";
import { nativeEpisodeDownloads } from "../lib/episodeDownloads";
import { bumpLibrary, useLibraryRevision } from "../lib/libraryRevision";
import type { ReadingSummary } from "../lib/reading";
import { goBack, navigate } from "../lib/navigation";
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
function saveFailure(error: unknown) {
  const e = error as { name?: string; code?: string; message?: string };
  const detail = [e?.name, e?.code, e?.message].join(" ");
  const full =
    /QuotaExceededError|ENOSPC|no space left|disk full|storage (is )?full/i;
  return full.test(detail)
    ? "Storage is full. Free up space, then retry this download."
    : "Could not save this recording. Check the connection and retry.";
}
async function recordings(repo: ReadingRepository) {
  const native = nativeEpisodeDownloads();
  const [catalog, local, saved, bytes, browser] = await Promise.all([
    loadReadingCatalog(repo),
    episodeCache.listDownloadedSummaries(),
    native?.list?.() ?? Promise.resolve([]),
    native?.storageBytes?.().catch(() => undefined),
    navigator.storage?.estimate?.().catch(() => undefined),
  ]);
  const entries: Entry[] = downloadChoices(
    catalog.episodes,
    catalog.remote,
    local,
    saved,
  ).map((row) => ({
    ...row,
    title:
      cleanTitle(row.ep.title).replace(/^S\d+E\d+\s*[-–—:·]\s*/i, "") ||
      displayTitle(row.ep),
    open: () => navigate({ page: "relisten", episode: row.ep, view: "player" }),
  }));
  const usage = bytes ?? browser?.usage;
  return {
    entries,
    warnings: catalog.warnings,
    size:
      usage === undefined
        ? undefined
        : (usage / 1048576).toFixed(1) +
          " MiB " +
          (bytes === undefined ? "used by this site" : "in saved recordings"),
  };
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
  // A cached page is playable immediately. Wait for the current account's
  // fresh listing before replacing or removing any copy.
  const [checked, markChecked] = useState<number>();
  const [failedSave, setFailedSave] = useState<{
    item: Entry;
    revision: number;
    message: string;
  }>();
  const [mix, showMix] = useState(false);
  const mixEpisodes = useMemo(
    () => (list?.entries ?? []).flatMap((e) => (e.copy && e.ep ? [e.ep] : [])),
    [list],
  );
  const [selected, select] = useState<Entry>();
  const [filter, setFilter] = useState<"saved" | "updates" | "all">("saved");
  const [busy, lock] = useState("");
  const lang = useAppLang();
  const host = nativeEpisodeDownloads();
  useEffect(() => {
    let active = true;

    markChecked(undefined);
    fail("");
    setFailedSave(undefined);
    select(undefined);
    void recordings(repository).then(
      (result) => {
        if (!active) return;
        setList(result);
        markChecked(revision);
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
  const retry =
    failedSave?.revision === revision && entries.includes(failedSave.item)
      ? failedSave
      : undefined;
  const shown = entries.filter(
    (e) => filter === "all" || (filter === "updates" ? !!e.update : e.copy),
  );
  const updating = !!busy || checked !== revision;
  async function change(item: Entry, remove = false) {
    const ep = remove ? item.ep : (item.update ?? item.ep);
    if (!ep || updating || !list?.entries.includes(item)) return;
    lock(item.id);
    fail("");
    setFailedSave(undefined);
    select(undefined);
    try {
      if (readingAccountScope() !== repository.scope) throw Error();
      if (ep.source === "drive") {
        if (!host) throw Error();
        if (remove) await host.remove(ep);
        else await host.download(ep);
      } else if (remove)
        await episodeCache.removeDownload(
          ep.id,
          ep.captureId,
          ep.createdAtMs || null,
        );
      else
        await episodeCache.downloadEpisode(ep.id, ep.captureId, ep.createdAtMs);
      bumpLibrary();
    } catch (cause) {
      if (remove)
        fail("Could not remove this download. Refresh the list and retry.");
      else setFailedSave({ item, revision, message: saveFailure(cause) });
    } finally {
      lock("");
    }
  }
  const pending =
    (loading && !list) ||
    (!list && !error) ||
    (books.some((b) => !b.source) && local === "checking");
  return (
    <section className="download-page" aria-label="Downloads">
      <button aria-label="Back to library" onClick={goBack}>
        <Icon name="back" />
      </button>
      <h1>Downloads</h1>
      {list && (
        <button
          type="button"
          className="coast-sheet-row"
          onClick={() => showMix(true)}
        >
          Offline mix
        </button>
      )}
      {mix && (
        <OfflineMix
          key={JSON.stringify([repository.scope, lang])}
          episodes={mixEpisodes}
          owner={repository.scope}
          lang={lang}
          close={() => showMix(false)}
        />
      )}
      <div className="download-info">
        <strong>
          {pending
            ? "Checking downloads…"
            : count === 1
              ? "1 local copy"
              : count + " local copies"}
        </strong>
        <span>Audio</span>
        {list?.size && <p>{list.size}</p>}
        <p>
          Removing a download keeps saved passages and the original recording.
        </p>
      </div>
      <ChoiceGroup
        label="Show downloads"
        kind="filter"
        value={filter}
        onChange={setFilter}
        options={
          [
            { value: "saved", label: "On device" },
            { value: "updates", label: "Updates" },
            { value: "all", label: "All" },
          ] as const
        }
      />
      {list?.warnings.map((w) => (
        <p key={w} role="status">
          {w}
        </p>
      ))}
      {(problem || error || local === "error") && (
        <p role="alert">
          {problem || error || "Could not check book audio."}
          <button onClick={bumpLibrary}>Refresh list</button>
        </p>
      )}
      {retry && (
        <p role="alert">
          <strong>{retry.item.title}</strong>
          {retry.message}{" "}
          {retry.item.copy && "You can still play the saved copy. "}
          <button disabled={updating} onClick={() => void change(retry.item)}>
            Retry download
          </button>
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
              <span data-coast-art="">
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
              <Glyph name="Step" />
            </button>
            {canSave && (!item.copy || item.update) && (
              <button disabled={updating} onClick={() => void change(item)}>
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
                disabled={updating}
                onClick={() => select(item)}
              >
                <Glyph name="Download" />
                <span>
                  Remove download<small>Keep the library copy</small>
                </span>
                <Glyph name="Step" />
              </button>
            )}
          </article>
        );
      })}
      {!pending && !shown.length && !error && (
        <p role="status">
          {filter === "updates"
            ? "No updates found."
            : filter === "all"
              ? "No books or recordings in this language."
              : "No downloads yet. Choose All to find a recording."}
        </p>
      )}
      {selected && list?.entries.includes(selected) && (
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
            stays in your library.
          </p>
          <button onClick={() => select(undefined)}>Cancel</button>
        </ReadingDialog>
      )}
    </section>
  );
}
