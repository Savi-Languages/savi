import type { ReactNode } from "react";
import Icon from "./Icon";
import ShowArtwork from "./ShowArtwork";
import "../coast/episodes.css";

export function ShowHeading({
  title,
  count,
  language,
  showKey,
  captureId,
  back,
  children,
}: {
  title: string;
  count: number;
  language?: string;
  showKey?: string;
  captureId?: string | null;
  back: () => void;
  children?: ReactNode;
}) {
  return (
    <header className="coast-series">
      <button type="button" aria-label="Back to shows" onClick={back}>
        <Icon name="back" size={20} />
        <span aria-hidden="true">Library</span>
      </button>
      {showKey === "" ? null : showKey ? (
        <ShowArtwork
          showKey={showKey}
          title={title}
          captureId={captureId}
          coast
          landscape
        />
      ) : (
        <span data-coast-art="" className="coast-landscape">
          <span className="coast-cover-placeholder">{title.slice(0, 1)}</span>
        </span>
      )}
      <h1>{title}</h1>
      {showKey === "" ? (
        <div>Recordings without a show</div>
      ) : (
        <div>
          {count} {count === 1 ? "episode" : "episodes"}
          {language && " · " + language}
          {children}
        </div>
      )}
    </header>
  );
}
