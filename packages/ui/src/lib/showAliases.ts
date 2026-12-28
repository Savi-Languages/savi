/** Reviewed aliases for legacy Netflix captures that predate stable show IDs.
 * Exact catalog matches only: do not infer identity from episode numbers,
 * adjacent Netflix IDs, fuzzy title similarity or automatic translation.
 * Keep this offline so library grouping never waits on a catalog request.
 */
const NETFLIX_ALIASES = [
  {
    id: "netflix:82772069",
    names: ["Tagusari Bros.", "Tagusari Bros", "田鎖ブラザーズ"],
    // https://www.tbscontents.com/en/program/tagusaribros
    // https://www.tbs.co.jp/TAGUSARI_bros/ links to Netflix title 82772069.
  },
  {
    id: "netflix:81779950",
    names: ["Black Forceps", "ブラックペアン"],
    // https://www.netflix.com/hr-en/title/81779950
    // https://www.netflix.com/jp/title/81779950
  },
] as const;

function normalized(name: string): string {
  return name
    .normalize("NFKC")
    .replace(/[\u200B\uFEFF]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

const idsByName = new Map(
  NETFLIX_ALIASES.flatMap(({ id, names }) =>
    names.map((name) => [normalized(name), id] as const),
  ),
);

export function legacyNetflixShowId(ep: {
  id: string;
  captureId?: string | null;
  show?: string | null;
}): string | null {
  // Never absorb a YouTube video/podcast with the same name into a TV series.
  if (!/^(?:ingest:)?netflix[:_]\d+$/.test(ep.captureId ?? ep.id)) return null;
  const folder = ep.id.includes("/") ? ep.id.split("/")[0] : null;
  const name = ep.show?.trim() || folder;
  return name ? (idsByName.get(normalized(name)) ?? null) : null;
}
