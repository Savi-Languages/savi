import type { ReactNode } from "react";
import "../coast/book-details.css";

export function BookSummary({
  title,
  lang,
  children,
}: {
  title: string;
  lang: string;
  children: ReactNode;
}) {
  return (
    <div className="audio-cover">
      <div className="book-landscape" />
      <strong>
        <span lang={lang}>{title}</span>
        <small>{children}</small>
      </strong>
    </div>
  );
}

export function BookMeter({
  label,
  value,
  total,
  caption,
  children,
}: {
  label: string;
  value: number;
  total: number;
  caption: string;
  children: ReactNode;
}) {
  return (
    <div className="book-meter">
      <strong>
        {label} <span>{caption}</span>
      </strong>
      <progress aria-label={label} max={total || 1} value={value} />
      <p>{children}</p>
    </div>
  );
}
