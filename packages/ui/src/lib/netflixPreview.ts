import { parseMediaTitle, type MediaIdentity } from "./mediaIdentity";
import type { ImportStatus, NetflixRow } from "./netflixImport";

export interface NetflixPreviewRow {
  row: NetflixRow;
  identity: MediaIdentity | null;
  status: ImportStatus;
  overrideCapture?: boolean;
  skip?: boolean;
}
export interface NetflixShowGroup {
  key: string;
  title: string;
  mediaType?: "tv" | "movie";
  entries: { index: number; value: NetflixPreviewRow }[];
  ready: number;
  imported: number;
  queued: number;
  needsReview: number;
  skipped: number;
}
export const viewingRecords = (count: number) =>
  `${count} viewing record${count === 1 ? "" : "s"}`;

const normalize = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const family = (title: string) => parseMediaTitle(title).title.split(/:\s+/)[0];
const identityGroup = (m: MediaIdentity) => `${m.mediaType}:${m.tmdbId}`;
export const needsNetflixReview = (r: NetflixPreviewRow) =>
  !r.skip &&
  ["needs-match", "needs-runtime", "needs-capture-match"].includes(r.status);

/**
 * Display grouping only. It never changes identity, row IDs or import
 * eligibility.
 */
export function groupNetflixRows(
  rows: NetflixPreviewRow[],
): NetflixShowGroup[] {
  const families = new Map<string, Map<string, MediaIdentity>>();
  for (const r of rows)
    if (r.identity?.mediaType === "tv") {
      const name = normalize(family(r.row.title));
      if (!families.has(name)) families.set(name, new Map());
      families.get(name)!.set(identityGroup(r.identity), r.identity);
    }
  const groups = new Map<string, NetflixShowGroup>();
  rows.forEach((value, index) => {
    const sourceTitle = family(value.row.title);
    const known = families.get(normalize(sourceTitle));
    const displayIdentity =
      value.identity ?? (known?.size === 1 ? [...known.values()][0] : null);
    const parsed = parseMediaTitle(value.row.title);
    const unknownTitle =
      parsed.season !== undefined || parsed.episode !== undefined || known
        ? sourceTitle
        : value.row.title;
    const key = displayIdentity
      ? identityGroup(displayIdentity)
      : `unmatched:${normalize(unknownTitle)}`;
    if (!groups.has(key))
      groups.set(key, {
        key,
        title: displayIdentity?.title ?? unknownTitle,
        mediaType: displayIdentity?.mediaType,
        entries: [],
        ready: 0,
        imported: 0,
        queued: 0,
        needsReview: 0,
        skipped: 0,
      });
    const group = groups.get(key)!;
    group.entries.push({ index, value });
    if (value.skip) group.skipped++;
    else if (value.status === "already-imported") group.imported++;
    else if (value.status === "queued") group.queued++;
    else if (needsNetflixReview(value)) group.needsReview++;
    else if (value.status === "ready") group.ready++;
  });
  for (const group of groups.values())
    group.entries.sort(
      (a, b) =>
        (a.value.identity?.season ?? Infinity) -
          (b.value.identity?.season ?? Infinity) ||
        (a.value.identity?.episode ?? Infinity) -
          (b.value.identity?.episode ?? Infinity) ||
        a.value.row.date.localeCompare(b.value.row.date) ||
        a.index - b.index,
    );
  return [...groups.values()].sort(
    (a, b) => a.title.localeCompare(b.title) || a.key.localeCompare(b.key),
  );
}
