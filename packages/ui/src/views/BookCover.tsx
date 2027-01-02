import { CoastJacket } from "./library/CoastJacket";
import type { EpisodeReadingSource } from "../lib/reading";
import ShowArtwork from "./ShowArtwork";
export default function BookCover({
  source,
  title,
  url,
  jacket = false,
}: {
  source?: EpisodeReadingSource;
  title: string;
  url?: string | null;
  jacket?: boolean;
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
        jacket={jacket}
        showKey={source.showKey}
        captureId={source.captureId}
        title={source.showTitle}
      />
    );
  if (jacket) return <CoastJacket title={title} />;
  return (
    <span className="coast-cover-placeholder" aria-hidden="true">
      {Array.from(title.trim()).slice(0, 2).join("")}
    </span>
  );
}
