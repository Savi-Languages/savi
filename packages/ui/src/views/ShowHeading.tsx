import type { ReactNode } from "react";
import Icon from "./Icon";
import ShowArtwork from "./ShowArtwork";
import "../coast/episodes.css";

export function ShowHeading({
  title,
  count,
  returnTo = "Library",
  language,
  lang,
  showKey,
  captureId,
  back,
  children,
}: {
  title: string;
  count?: number;
  returnTo?: string;
  language?: string;
  lang?: string;
  showKey?: string;
  captureId?: string | null;
  back: () => void;
  children?: ReactNode;
}) {
  return (
    <header className="coast-series">
      <button type="button" aria-label="Back to shows" onClick={back}>
        <Icon name="back" size={20} />
        <span aria-hidden="true">{returnTo}</span>
      </button>
      <div className="series-banner">
        {showKey ? (
          <ShowArtwork
            showKey={showKey}
            title={title}
            captureId={captureId}
            coast
            jacket
          />
        ) : null}
        <div className="series-caption">
          <h1 tabIndex={-1} lang={lang}>
            {title}
          </h1>
          <span>
            {showKey === ""
              ? "Recordings without a show"
              : count === undefined
                ? "Episodes"
                : count + (count === 1 ? " episode" : " episodes")}
            {language && showKey !== "" && " · " + language}
          </span>
        </div>
      </div>
      {children}
    </header>
  );
}
