import type { ReactNode } from "react";
import { Glyph } from "./Glyph";

export function StudioPageHeading({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <header className="pagehead">
      <div className="titlepair">
        <h1>{title}</h1>
        {children}
      </div>
    </header>
  );
}

export function StudioLanguageButton({ language }: { language: string }) {
  return (
    <button
      type="button"
      className="btn soft sm pill"
      data-command="go:language"
    >
      <Glyph name="Language" />
      <span>{language}</span>
    </button>
  );
}
