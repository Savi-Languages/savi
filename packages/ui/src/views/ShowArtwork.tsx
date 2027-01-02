import { useState } from "react";
import { generatedTile, youtubeThumbnail } from "../lib/showTile";
import { CoastJacket } from "./library/CoastJacket";
import { usePosterState } from "../lib/usePoster";
import "./showShelf.css";

/** These small silhouettes keep the
 * offline monogram recognizable at either size. */
function Landscape({ scene }: { scene: number }) {
  return (
    <svg
      className="show-landscape"
      viewBox="0 0 200 112"
      preserveAspectRatio="xMidYMid slice"
      focusable="false"
    >
      <g fill="#fff5d6">
        <circle
          cx={scene === 1 ? 127 : 153}
          cy={scene === 2 ? 53 : 36}
          r={scene === 3 ? 24 : 16}
          opacity=".14"
        />
        <circle
          cx={scene === 1 ? 127 : 153}
          cy={scene === 2 ? 53 : 36}
          r={scene === 3 ? 19 : 12}
          opacity=".93"
        />
        <path
          opacity=".65"
          d={
            "M74 16h2v2h-2zm24 13h1v1h-1zm83-13h2v2h-2zm-65 32h2v2" +
            "h-2zM34 23h1v1h-1z"
          }
        />
      </g>
      {scene === 0 ? (
        <>
          <path
            fill="#f9ece0"
            opacity=".38"
            d="m0 100 60-33 26 7 38-36 38 27 38-19v66H0Z"
          />
          <path
            fill="#fff8e9"
            opacity=".85"
            d="m106 55 18-17 21 15-17-6-6 5-1-6z"
          />
          <path
            fill="#070d24"
            opacity=".48"
            d="m0 84 68 2 42-14 32 6 58-20v54H0Z"
          />
          <path fill="#070d24" opacity=".6" d="m0 99 80-6 98-16 22 4v31H0Z" />
        </>
      ) : scene === 1 ? (
        <>
          <path
            fill="#fff8ed"
            opacity=".3"
            d="M0 95Q80 60 104 70t96-38v80H0Z"
          />
          <path
            fill="#080a26"
            opacity=".52"
            d="M0 93q75-13 94-8t106-27v54H0Z"
          />
          <path
            fill="#080a26"
            opacity=".72"
            d={
              "m100 112 36-20-9 1 11-16-6 2 9-17 9 17-6-2 10 16-8-2 " +
              "17 9-9-10 15-24-9 4 13-27 12 24-6-2 14 25-8-2 15 11v13z"
            }
          />
        </>
      ) : scene === 2 ? (
        <>
          <path
            fill="#f6dedf"
            opacity=".28"
            d="M0 79h200v33H0zM111 45h21v2h-21zM162 50h31v2h-31z"
          />
          <path
            fill="#080a25"
            opacity=".52"
            d="M0 67q64 11 128 12H0ZM200 56q-19 15-53 23h53Z"
          />
          <path
            fill="#fff3d4"
            opacity=".68"
            d={
              "M129 82h41v2h-41zm11 5h17v2h-17zm-9 6h32v2h-32zm8 8h7" +
              "v2h-7zM112 112l-4-42 4 10 16 16z"
            }
          />
          <path fill="#0b1125" d="M93 99h36l-6 5h-24zm13-27v24H95z" />
        </>
      ) : (
        <>
          <path
            fill="#100d2c"
            opacity=".42"
            d="M0 89h76V70h13V57h17v10h12V41h10v29h22V54h14v-9h15v23h21v44H0Z"
          />
          <path
            fill="#090e22"
            opacity=".74"
            d={
              "M0 100h57V86h37V75h22v15h12V62h5V37h2v25h6v22h12V69h2" +
              "5V55h7V36h2v19h6v23h7v34H0Z"
            }
          />
          <path
            fill="#ffdfa1"
            opacity=".8"
            d={
              "M99 81h3v3h-3zm7 0h3v3h-3zm27-13h3v6h-3zm26 8h4v3h-4z" +
              "m8 0h4v3h-4zm0 7h4v3h-4zm17-22h3v4h-3z"
            }
          />
        </>
      )}
    </svg>
  );
}

export default function ShowArtwork({
  showKey,
  title,
  captureId,
  coast = false,
  landscape = !coast,
  jacket = false,
}: {
  coast?: boolean;
  landscape?: boolean;
  jacket?: boolean;
  showKey: string;
  title: string;
  captureId?: string | null;
}) {
  const tile = generatedTile(showKey, title);
  const thumb = youtubeThumbnail(captureId);
  const fetched = usePosterState(showKey, title, thumb === null);
  const [failed, setFailed] = useState<string[]>([]);
  const [loaded, setLoaded] = useState<string>();
  const art = [fetched?.backdropUrl, fetched?.posterUrl, thumb].find(
    (url): url is string => !!url && !failed.includes(url),
  );
  const letterbox = art && art === fetched?.posterUrl;
  return (
    <span
      className="show-art"
      data-coast-art=""
      aria-hidden="true"
      style={landscape ? { background: tile.background } : undefined}
    >
      {(!art || loaded !== art) &&
        (jacket ? (
          fetched === undefined || art ? (
            <span className="coast-cover-placeholder" />
          ) : (
            <CoastJacket title={title} identity={showKey} />
          )
        ) : !landscape ? (
          <span className="coast-cover-placeholder">{tile.initials}</span>
        ) : (
          <>
            <Landscape scene={tile.scene} />
            <span className="show-initials">{tile.initials}</span>
          </>
        ))}
      {art && (
        <img
          key={art}
          src={art}
          alt=""
          loading="lazy"
          className={letterbox ? "show-poster" : undefined}
          style={{ opacity: loaded === art ? 1 : 0 }}
          onLoad={() => setLoaded(art)}
          onError={() => setFailed((urls) => [...urls, art])}
        />
      )}
    </span>
  );
}

export function EpisodeCover({
  episode,
}: {
  episode: {
    showId?: string | null;
    show?: string | null;
    title: string;
    captureId?: string | null;
  };
}) {
  return (
    <ShowArtwork
      coast
      showKey={episode.showId?.trim() || episode.show?.trim() || ""}
      title={episode.show?.trim() || episode.title}
      captureId={episode.captureId}
    />
  );
}
