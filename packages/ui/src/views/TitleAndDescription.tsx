import type { ReactNode } from "react";

export function TitleAndDescription({
  as: Element = "span",
  title,
  description,
}: {
  as?: "span" | "div";
  title: ReactNode;
  description?: ReactNode;
}) {
  return (
    <Element>
      <strong>{title}</strong>
      {description != null && <small>{description}</small>}
    </Element>
  );
}
