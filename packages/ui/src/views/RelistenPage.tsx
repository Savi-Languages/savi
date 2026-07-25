import { generatedTile, youtubeThumbnail } from "../lib/showTile";
import { usePoster } from "../lib/usePoster";
import { useShowLibrary, type ShowEntry } from "../lib/showLibrary";
import PageHeader from "./PageHeader";

interface Props {
  onOpenShow(showKey: string): void;
}

/** Re-listen (SV-22): shows first, episodes one level in. The old list put
 *  every episode of every show in one flat column, which stopped being
 *  navigable at about two shows. */
export default function RelistenPage({ onOpenShow }: Props) {
  const { shows, ungrouped, loading, unwired, error } = useShowLibrary();

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5 p-4 md:p-6">
      <PageHeader
        title="Re-listen"
        subtitle={
          shows.length > 0
            ? `${shows.length} show${shows.length === 1 ? "" : "s"}`
            : "What you've captured"
        }
      />

      {unwired ? (
        <Empty>
          Re-listen episodes live on your computer. Open Savi on the desktop to capture and
          play them.
        </Empty>
      ) : error ? (
        <Empty>Couldn't reach the library — {error}</Empty>
      ) : loading ? (
        <Empty>Loading…</Empty>
      ) : shows.length === 0 && ungrouped.length === 0 ? (
        <Empty>
          Nothing captured yet. Watch something with the browser extension and it will
          appear here.
        </Empty>
      ) : (
        <>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {shows.map((show) => (
              <li key={show.key}>
                <ShowTile show={show} onOpen={() => onOpenShow(show.key)} />
              </li>
            ))}
          </ul>

          {ungrouped.length > 0 && (
            <button
              type="button"
              onClick={() => onOpenShow("")}
              className="min-h-11 self-start rounded-[10px] border border-border px-4 text-[15px] text-muted hover:bg-surface-2 hover:text-text"
            >
              {ungrouped.length} loose episode{ungrouped.length === 1 ? "" : "s"}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-card border border-dashed border-border bg-surface p-8 text-center text-[15px] text-muted">
      {children}
    </div>
  );
}

function ShowTile({ show, onOpen }: { show: ShowEntry; onOpen(): void }) {
  const tile = generatedTile(show.key, show.label);
  // YouTube thumbnails are free and keyless, unlike anything TMDB could
  // resolve for a video id. They're 16:9 in a 2:3 frame, so the artwork is
  // letterboxed over a blurred copy of itself rather than cropped — cropping a
  // thumbnail to portrait usually cuts the subject out of it.
  const thumb = youtubeThumbnail(show.cover.captureId);
  // Only ask the cloud when nothing cheaper already answered. A 501 (no TMDB
  // token on this deployment) resolves to null like any other failure, so the
  // generated tile below is always a complete fallback.
  const poster = usePoster(show.key, show.label, thumb === null);
  const art = poster ?? thumb;

  return (
    <button type="button" onClick={onOpen} className="group flex w-full flex-col gap-2 text-left">
      <div
        className="relative aspect-[2/3] w-full overflow-hidden rounded-card border border-border transition-[border-color,transform] group-hover:-translate-y-0.5 group-hover:border-accent"
        style={art ? undefined : { background: tile.background }}
      >
        {art ? (
          <>
            {/* A TMDB poster is already 2:3 and fills the frame; a YouTube
                thumbnail is 16:9, so it is letterboxed over a blurred copy of
                itself — cropping one to portrait usually cuts the subject out. */}
            {poster === null && (
              <img
                src={art}
                alt=""
                aria-hidden
                className="absolute inset-0 h-full w-full scale-110 object-cover blur-xl saturate-150"
              />
            )}
            <img
              src={art}
              alt=""
              className={
                poster === null
                  ? "absolute inset-0 m-auto max-h-full w-full object-contain"
                  : "absolute inset-0 h-full w-full object-cover"
              }
              loading="lazy"
            />
          </>
        ) : (
          <span className="absolute inset-0 flex items-center justify-center text-4xl font-semibold text-text/80">
            {tile.initials}
          </span>
        )}
        <span className="absolute bottom-1.5 right-1.5 rounded-full bg-bg/75 px-2 py-0.5 text-xs tabular-nums text-muted backdrop-blur-sm">
          {show.episodeCount}
        </span>
      </div>
      <span className="line-clamp-2 text-sm leading-snug text-text group-hover:text-accent">
        {show.label}
      </span>
    </button>
  );
}
