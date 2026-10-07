// Turning a session's `source` into something a person recognises (SV-22).
//
// The raw strings are provenance keys, not names — "watch:netflix:80220491",
// "flashcard:023e3f85-…", "ambient:com.rosettastone.Learn" — and a stats page
// that lists opaque ids fails at the one job it has. Everything here is a pure
// display derivation; nothing is rewritten at rest.

import { displayTitle, showGroups } from "./episodeDisplay";
import type { EpisodeSummary } from "./types";

/** Platform ids we can name. Extend as capture adapters are added. */
const PLATFORMS: Record<string, string> = {
  netflix: "Netflix",
  youtube: "YouTube",
  disney: "Disney+",
  hulu: "Hulu",
  primevideo: "Prime Video",
};

/** Lookups the label function needs — built once from the library. */
export interface SourceNames {
  /** `showGroups` key (usually "netflix:80209013") → show display name. */
  shows: ReadonlyMap<string, string>;
  /** Library id ("Show/S01E11") → episode display title. */
  episodes: ReadonlyMap<string, string>;
}

export const EMPTY_SOURCE_NAMES: SourceNames = {
  shows: new Map(),
  episodes: new Map(),
};

/** Build the lookups from an episode list (the daemon's `GET /v2/episodes`). */
export function buildSourceNames(
  episodes: readonly EpisodeSummary[],
): SourceNames {
  const groups = showGroups([...episodes]);
  const shows = new Map<string, string>();
  const episodeTitles = new Map<string, string>();
  for (const ep of episodes) {
    const key = groups.keyFor(ep);
    const label = groups.labelFor(ep);
    if (key !== null && label !== null && !shows.has(key))
      shows.set(key, label);
    episodeTitles.set(ep.id, displayTitle(ep, label));
  }
  return { shows, episodes: episodeTitles };
}

/**
 * "some-show-s01e02" → "Some Show S01E02" (SV-44).
 *
 * Local-file episode ids are a slug of the filename-derived title, so the
 * original spacing and casing are gone by the time this runs. Reversing the
 * slug is lossy — a title with a real hyphen comes back with a space — but a
 * readable approximation beats printing the slug, which is the failure this
 * whole module exists to prevent. Season/episode markers are re-uppercased
 * because "S01e02" reads as a typo.
 */
function unslugify(slug: string): string {
  const words = slug
    .split("-")
    .filter((w) => w.length > 0)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  return words
    .join(" ")
    .replace(/\bS(\d{1,3})e(\d{1,4})\b/g, (_m, se, ep) => `S${se}E${ep}`);
}

/** "com.rosettastone.Learn" → "Rosettastone Learn"; "Spotify" → "Spotify". */
function prettyBundleId(bundle: string): string {
  // An iPad app on Apple silicon carries a `maccatalyst.` wrapper before its
  // real reverse-DNS id. Without stripping it, the vendor-segment drop below
  // eats "maccatalyst" instead of "com" and the label reads
  // "Com Rosettastone Totale Companionhd" — which also hid the wrapper from
  // the one person deciding what to type into the deliberate-apps list.
  const unwrapped = bundle.replace(/^maccatalyst\./i, "");
  const parts = unwrapped.split(".").filter((p) => p.length > 0);
  // Reverse-DNS: the vendor and product are the tail; "com"/"org"/"io" carry
  // nothing a reader wants.
  const meaningful = parts.length > 2 ? parts.slice(1) : parts;
  const words = (meaningful.length > 0 ? meaningful : [bundle]).map(
    (p) => p.charAt(0).toUpperCase() + p.slice(1),
  );
  // Drop a trailing "App"/"Desktop"-style noise word when something precedes
  // it.
  if (
    words.length > 1 &&
    /^(app|desktop|mac|osx)$/i.test(words[words.length - 1])
  )
    words.pop();
  return words.join(" ");
}

/**
 * A human label for an engagement session's `source`.
 *
 * Falls back progressively rather than ever showing a raw key: known show →
 * platform + id → the bare id. `names` is empty on web (no daemon to ask), so
 * the platform fallback is the common path there, not an error case.
 */
export function sourceLabel(
  source: string,
  names: SourceNames = EMPTY_SOURCE_NAMES,
): string {
  const cut = source.indexOf(":");
  if (cut === -1) return source;
  const kind = source.slice(0, cut);
  const rest = source.slice(cut + 1);

  if (kind === "flashcard") {
    // The rest is a session UUID — meaningless to show, and the count of
    // distinct sessions is already visible as separate rows.
    return "Flashcard session";
  }

  if (kind === "chat") {
    // `chat:<sceneId>` — the id is a UUID and means nothing on screen; the
    // scene's own title lives with the saved scene, not in the engagement log.
    return "Scene practice";
  }

  if (kind === "ambient") {
    return rest.length > 0 ? prettyBundleId(rest) : "Ambient audio";
  }

  if (kind === "relisten") {
    return names.episodes.get(rest) ?? rest;
  }

  if (kind === "watch") {
    // `watch:<episodeId>`, where episodeId is the platform-stable show id
    // ("netflix:80220491") — the same key showGroups uses.
    const named = names.shows.get(rest);
    if (named !== undefined) return named;

    // A video played from disk (SV-44). There is no platform to name and no
    // catalogue id to show — the slug IS the title, so say what it is and where
    // it came from, rather than "file · some-show-s01e02".
    if (rest.startsWith("file:")) {
      const slug = rest.slice("file:".length);
      return slug.length > 0 ? `${unslugify(slug)} (local file)` : "Local file";
    }

    const platformCut = rest.indexOf(":");
    if (platformCut !== -1) {
      const platform = rest.slice(0, platformCut).toLowerCase();
      const id = rest.slice(platformCut + 1);
      // "netflix.com" and "netflix" are the same platform; episode-id
      // derivation produces both depending on the page it ran on.
      const base = platform.replace(/\.(com|tv|co\.[a-z]+)$/, "");
      const pretty = PLATFORMS[base];
      if (pretty !== undefined) {
        // A bare host-only id ("netflix.com:netflix") means the extension
        // couldn't identify the title on that page — say so rather than
        // printing the platform twice.
        return id.toLowerCase() === base
          ? `${pretty} (unidentified)`
          : `${pretty} · ${id}`;
      }
      return `${platform} · ${id}`;
    }
    return rest;
  }

  return rest;
}
