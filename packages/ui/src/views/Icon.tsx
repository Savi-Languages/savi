import type { ReactNode } from "react";

/** Every icon the UI draws, as inline SVG on a 24-grid with a 1.8 stroke in
 *  `currentColor` — one style, one file, rather than an icon dependency or
 *  emoji. Emoji are the thing this replaces: the three webviews we ship on
 *  (WKWebView, WebView2, WebKitGTK) each render them with a different font,
 *  so a glyph that reads as an icon on one is a coloured blob on another —
 *  and `☁ ⚠ ▶ ⏮` even flip between text and emoji presentation per platform.
 *
 *  Paths are Lucide-style. `filled` icons (play, pause, skips, the flagged
 *  marker) are solid shapes: a stroked triangle is not a play button. */
const ICONS = {
  signOut: <path d="M10 4H4v16h6M9 12h12m-5-5 5 5-5 5" />,
  pointer: <path d="m4 4 16 7-7 2-2 7Z" />,
  chevronRight: <path d="m9 6 6 6-6 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </>
  ),
  home: <path d="M3 10 12 3l9 7v11h-6v-7H9v7H3Z" />,
  refresh: (
    <>
      <path d="M20 7v5h-5M4 17v-5h5" />
      <path d="M5.4 8a7.5 7.5 0 0 1 12-2l2.6 3M4 15l2.6 3a7.5 7.5 0 0 0 12-2" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.8" />
      <path d="m16 16 5 5" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <ellipse cx="12" cy="12" rx="4" ry="9" />
      <path d="M3 12h18" />
    </>
  ),
  forward: <path d="m9 5 7 7-7 7" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  back: <path d="m11 5-7 7 7 7M4 12h16" />,
  sliders: (
    <>
      <path d="M4 7h5m4 0h7M4 17h9m4 0h3" />
      <circle cx="11" cy="7" r="2" />
      <circle cx="15" cy="17" r="2" />
    </>
  ),
  // ── App navigation (AppShell) ─────────────────────────────────────
  library: <path d="M4 4v16M8 4v16M12 6v14M16 4l4 16" />,
  headphones: (
    <>
      <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
      <path
        d={
          "M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 " +
          "2 " +
          "0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"
        }
      />
    </>
  ),
  review: (
    <>
      <rect x="3" y="5" width="14" height="14" rx="2" />
      <path d="M7 9h6M7 13h4" />
      <path d="M17 3h4v4" />
    </>
  ),
  media: (
    <>
      <rect x="2" y="4" width="20" height="13" rx="2" />
      <path d="M8 21h8M12 17v4" />
      <path d="m10 8 4.5 2.5-4.5 2.5z" />
    </>
  ),
  stats: (
    <>
      <path d="M3 21h18" />
      <rect x="5" y="12" width="3.5" height="6" rx="1" />
      <rect x="10.25" y="7" width="3.5" height="11" rx="1" />
      <rect x="15.5" y="3" width="3.5" height="15" rx="1" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path
        d={
          "M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06a2 2 0 1 1-2.83 " +
          "2.83l-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1 1.56V21a2 2 " +
          "0 " +
          "1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 " +
          "0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 " +
          ".34-1.88 1.7 1.7 0 0 0-1.56-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 " +
          "1.56-1.11 1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 " +
          "2.83-2.83l.06.06a1.7 1.7 0 0 0 1.88.34H9a1.7 1.7 0 0 0 " +
          "1-1.56V3a2 2 " +
          "0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.56 1.7 1.7 0 0 0 " +
          "1.88-.34l.06-.06a2 " +
          "2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.88V9a1.7 1.7 0 0 0 " +
          "1.56 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z"
        }
      />
    </>
  ),

  // ── Review options (ReviewPage) ───────────────────────────────────
  /** Captions: an episode is reviewed through its subtitle lines. */
  captions: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M7 12h2M12 12h5M7 15.5h6M16 15.5h1" />
    </>
  ),
  /** A stack of flashcards. */
  cards: (
    <>
      <rect x="3" y="8" width="15" height="12" rx="2" />
      <path d="M7 5h13a1 1 0 0 1 1 1v10" />
      <path d="M7 12h7M7 15.5h4" />
    </>
  ),
  /** Audio waveform: familiar audio kept within earshot. */
  waveform: <path d="M3 10v4M7 6v12M11 9v6M15 3v18M19 8v8" />,

  // ── Status & actions ──────────────────────────────────────────────
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  moon: <path d="M20.9 13a9 9 0 0 1-9.9-9.9A9 9 0 1 0 20.9 13Z" />,
  x: <path d="M18 6 6 18M6 6l12 12" />,
  star: (
    <path
      d={
        "m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 " +
        "9.5l6.1-.9z"
      }
    />
  ),
  warning: (
    <>
      <path d="M12 4 2.8 19.5a1 1 0 0 0 .9 1.5h16.6a1 1 0 0 0 .9-1.5z" />
      <path d="M12 10v4M12 17.5h.01" />
    </>
  ),
  cloud: <path d="M17.5 19H9a7 7 0 1 1 6.7-9h1.8a4.5 4.5 0 1 1 0 9z" />,
  trash: (
    <>
      <path d="M4 7h16M10 11v6M14 11v6" />
      <path d="M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13" />
      <path d="M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7" />
    </>
  ),
  book: (
    <>
      <path d="M12 7v14" />
      <path
        d={
          "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 " +
          "4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"
        }
      />
    </>
  ),
  /** The flagged-line marker — solid, so it reads at 16px beside text. */
  flag: (
    <path
      d={
        "M5 21V4a1 1 0 0 1 1-1h11.6a1 1 0 0 1 .8 1.6L15.5 9l2.9 4.4a1 1 0 0 " +
        "1-.8 1.6H5"
      }
      fill="currentColor"
      stroke="none"
    />
  ),
  /** Two overlapping frames: multiple captures ("takes") of one episode. */
  copies: (
    <>
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </>
  ),
  folder: <path d="M3 6V4h7l2 3h9v13H3V6Z" />,
  file: <path d="M5 3h9l5 5v13H5ZM14 3v6h5M9 13h6M9 17h6" />,
  share: (
    <>
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="5" r="3" />
      <circle cx="18" cy="19" r="3" />
      <path d="m9 10.5 6-4m-6 7 6 4" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11M7 10.5l5 5 5-5" />
      <path d="M4 19h16" />
    </>
  ),
  sparkles: (
    <>
      <path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
      <path d="m19 16 .7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z" />
    </>
  ),
  "chevron-left": <path d="m15 18-6-6 6-6" />,
  "chevron-right": <path d="m9 18 6-6-6-6" />,

  // ── Transport ─────────────────────────────────────────────────────
  play: (
    <path
      d={
        "M7 4.5v15a.5.5 0 0 0 .8.4l11.6-7.5a.5.5 0 0 0 0-.8L7.8 4.1a.5.5 0 0 " +
        "0-.8.4z"
      }
      fill="currentColor"
      stroke="none"
    />
  ),
  pause: (
    <>
      <rect
        x="6"
        y="4"
        width="4"
        height="16"
        rx="1"
        fill="currentColor"
        stroke="none"
      />
      <rect
        x="14"
        y="4"
        width="4"
        height="16"
        rx="1"
        fill="currentColor"
        stroke="none"
      />
    </>
  ),
  "skip-back": (
    <>
      <path
        d={
          "M19 5v14a.5.5 0 0 1-.8.4L8 12.4a.5.5 0 0 1 0-.8l10.2-7a.5.5 0 0 1 " +
          ".8.4z"
        }
        fill="currentColor"
        stroke="none"
      />
      <rect
        x="4"
        y="4"
        width="2.5"
        height="16"
        rx="1"
        fill="currentColor"
        stroke="none"
      />
    </>
  ),
  /** Situation practice (SV-10): a speech bubble. */
  "find-word": (
    <path
      d={
        "M3 8V5a2 2 0 012-2h3m8 0h3a2 2 0 012 2v3M3 16v3a2 2 0 002 2h3" +
        "m8 0h3a2 2 0 002-2v-3M15 12a3 3 0 11-6 0 3 3 0 016 0Zm-1 2 2 2"
      }
    />
  ),
  privacy: <path d="M12 2 3 6v6q0 6 9 10 9-4 9-10V6zM9 12l2 2 4-4" />,
  muted: <path d="M3 9h4l5-4v14l-5-4H3zM16 10l5 5M21 10l-5 5" />,
  volume: (
    <path d="M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14" />
  ),
  speech: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 21l1.9-5.4A8 8 0 1 1 21 12z" />,
  "skip-forward": (
    <>
      <path
        d={
          "M5 5v14a.5.5 0 0 0 .8.4L16 12.4a.5.5 0 0 0 0-.8l-10.2-7a.5.5 0 0 " +
          "0-.8.4z"
        }
        fill="currentColor"
        stroke="none"
      />
      <rect
        x="17.5"
        y="4"
        width="2.5"
        height="16"
        rx="1"
        fill="currentColor"
        stroke="none"
      />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;
export const ICON_NAMES = Object.keys(ICONS) as IconName[];

export default function Icon({
  name,
  size = 20,
  className,
}: {
  name: IconName;
  /** Rendered box in px — the 24-grid scales to it. */
  size?: number;
  className?: string;
}): ReactNode {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      // `shrink-0` because most sites are flex rows; the slight negative
      // alignment sits a 14–16px icon on the text baseline when inline.
      className={`inline-block shrink-0 align-[-0.15em] ${
        className ?? ""
      }`.trim()}
    >
      {ICONS[name]}
    </svg>
  );
}
