import type { EpisodeReadingSource } from "../lib/reading";
import ShowArtwork from "./ShowArtwork";
export default function BookCover({
  source,
  title,
  url,
}: {
  source?: EpisodeReadingSource;
  title: string;
  url?: string | null;
}) {
  if (url)
    return (
      <span className="show-art">
        <img src={url} alt="" />
      </span>
    );
  if (source)
    return (
      <ShowArtwork
        key={source.showKey}
        coast
        showKey={source.showKey}
        captureId={source.captureId}
        title={source.showTitle}
      />
    );
  return (
    <span className="coast-cover-placeholder" aria-hidden="true">
      {Array.from(title.trim()).slice(0, 2).join("")}
    </span>
  );
}
