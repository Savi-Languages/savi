import type { ReactNode } from "react";
import { Glyph } from "../coast/studio/Glyph";
import Icon from "./Icon";

export default function ShowCard({
  title,
  lang,
  artwork,
  description,
  progress,
  onOpen,
  command,
  studio = false,
}: {
  title: string;
  lang?: string;
  artwork: ReactNode;
  description?: string;
  progress?: string;
  onOpen?: () => void;
  command?: string;
  studio?: boolean;
}) {
  return (
    <button
      type="button"
      className={studio ? "showCard" : "show-tile"}
      onClick={onOpen}
      data-command={command}
    >
      {artwork}
      <span className={studio ? "showText" : "show-caption"}>
        <strong>{lang ? <span lang={lang}>{title}</span> : title}</strong>
        {!studio && " "}
        {description !== undefined && <small>{description}</small>}
        {progress && <small className="seriesPlace">{progress}</small>}
      </span>
      {studio ? (
        <Glyph name="Step" />
      ) : (
        <Icon className="show-disclosure" name="forward" size={17} />
      )}
    </button>
  );
}
