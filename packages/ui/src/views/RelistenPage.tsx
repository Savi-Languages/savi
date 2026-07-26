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
          {/* Wider cards, fewer per row: 16:9 artwork needs the width, and a
              show is a bigger decision than a thumbnail grid implies. */}
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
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
  const fetched = usePoster(show.key, show.label, thumb === null);
  // Tiles are 16:9, so the BACKDROP is the primary artwork and the portrait
  // poster is the fallback — a poster cropped to landscape usually loses the
  // title treatment, which is the part that makes a show recognisable.
  const art = fetched?.backdropUrl ?? fetched?.posterUrl ?? thumb;
  // A portrait poster in a landscape frame still needs letterboxing; a
  // backdrop and a YouTube thumbnail both fill it natively.
  const letterbox = art !== null && art === fetched?.posterUrl && !fetched?.backdropUrl;

  return (
    <button type="button" onClick={onOpen} className="group flex w-full flex-col gap-2 text-left">
      <div
        className="relative aspect-video w-full overflow-hidden rounded-card border border-border transition-[border-color,transform] group-hover:-translate-y-0.5 group-hover:border-accent"
        style={art ? undefined : { background: tile.background }}
      >
        {art ? (
          <>
            {letterbox && (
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
                letterbox
                  ? "absolute inset-0 m-auto h-full max-w-full object-contain"
                  : "absolute inset-0 h-full w-full object-cover"
              }
              loading="lazy"
            />
            {/* Artwork rarely carries the show name legibly at tile size, so
                the label sits over a gradient rather than below the card. The
                scrim is near-opaque at the base and reaches high: thumbnails
                are frequently bright right where the text lands. `pr-10`
                reserves the count badge's corner. */}
            <span className="absolute inset-x-0 bottom-0 line-clamp-2 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-2.5 pb-2 pr-10 pt-8 text-sm font-medium text-white [text-shadow:0_1px_3px_rgb(0_0_0/0.9)]">
              {show.label}
            </span>
          </>
        ) : (
          <span className="absolute inset-0 flex items-center justify-center px-3 text-center text-xl font-semibold text-text/80">
            {show.label}
          </span>
        )}
        <span className="absolute bottom-1.5 right-1.5 rounded-full bg-bg/75 px-2 py-0.5 text-xs tabular-nums text-muted backdrop-blur-sm">
          {show.episodeCount}
        </span>
      </div>
      {/* The name lives on the artwork now; only the generated tile needs no
          second copy, so nothing repeats. */}
    </button>
  );
}
