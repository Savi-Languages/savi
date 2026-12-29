import type { ReactNode } from "react";
import { Glyph } from "./Glyph";

export default function ShortcutRow({
  command,
  children,
  art,
  artClassName,
}: {
  command: string;
  children: ReactNode;
  art: ReactNode;
  artClassName?: string;
}) {
  return (
    <button type="button" className="more-link" data-command={command}>
      <span className={artClassName}>{art}</span>
      <strong>{children}</strong>
      <Glyph name="Step" />
    </button>
  );
}
