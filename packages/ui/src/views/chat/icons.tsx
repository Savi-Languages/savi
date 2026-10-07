// Scene-practice icons, in the app's own hand.
//
// Emoji were standing in for these (🔊, 🎤) and they were the only emoji in
// the product's chrome — a different weight, a different colour, and a
// different glyph on each of the three webviews we ship on, since the font
// comes from the OS. These follow `AppShell`'s `PageIcon`: 24-unit box,
// currentColor stroke at 1.8, round caps and joins, so they inherit whatever
// the surrounding text is doing and match the rest of the app.

import type { ReactNode } from "react";

/** The one place the stroke weight is stated, shared with `AppShell`. */
const common = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

/** Play this line aloud. A speaker with two waves. */
export function SpeakerIcon({ size = 16 }: { size?: number }): ReactNode {
  return (
    <svg {...common} width={size} height={size}>
      <path d="M11 5 6 9H3v6h3l5 4z" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M18.5 5.5a9 9 0 0 1 0 13" />
    </svg>
  );
}

/** Hold to speak. */
export function MicIcon({ size = 16 }: { size?: number }): ReactNode {
  return (
    <svg {...common} width={size} height={size}>
      <rect x="9" y="2" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <path d="M12 18v3" />
    </svg>
  );
}

/** Recording. A filled dot, because it is a state rather than an action —
 *  the only solid glyph in the set, which is what makes it read as "live". */
export function RecordingIcon({ size = 16 }: { size?: number }): ReactNode {
  return (
    <svg
      {...common}
      width={size}
      height={size}
      fill="currentColor"
      stroke="none"
    >
      <circle cx="12" cy="12" r="6" />
    </svg>
  );
}
