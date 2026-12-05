import { describe, expect, it } from "vitest";
import { groupNetflixRows, type NetflixPreviewRow } from "./netflixPreview";
function row(
  title: string,
  id?: number,
  episode = 1,
  status: NetflixPreviewRow["status"] = "ready",
): NetflixPreviewRow {
  return {
    row: { title, date: "2026-09-01", ordinal: 0, line: 2 },
    identity: id
      ? {
          mediaType: "tv",
          tmdbId: id,
          title: "Catalog Show",
          season: 1,
          episode,
          runtimeMinutes: 24,
        }
      : null,
    status,
  };
}
describe("grouped Netflix preview", () => {
  it(
    "groups scattered episodes and aliases by series, retaining original " +
      "row indexes",
    () => {
      const rows = [
        row("Alias: Episode 2", 1, 2),
        row("Other: Episode 1", 2),
        row("Alias: Episode 1", 1),
      ];
      const groups = groupNetflixRows(rows);
      expect(groups).toHaveLength(2);
      expect(groups[0].entries.map((e) => e.index)).toEqual([2, 0]);
      expect(rows[0].row.title).toBe("Alias: Episode 2");
    },
  );
  it(
    "keeps unresolved episodes with their show without assigning them an " +
      "identity",
    () => {
      const rows = [
        row("Alias: Season 1: Episode 2", 1),
        row("Alias: Season 1: Unknown name", undefined, 1, "needs-match"),
      ];
      const groups = groupNetflixRows(rows);
      expect(groups).toHaveLength(1);
      expect(groups[0].needsReview).toBe(1);
      expect(groups[0].entries[1].value.identity).toBeNull();
    },
  );
  it("keeps separate remakes and their unresolved version separate", () => {
    const groups = groupNetflixRows([
      row("Show: Episode 1", 1),
      row("Show: Episode 1", 2),
      row("Show: Episode 2", undefined, 2, "needs-match"),
    ]);
    expect(groups).toHaveLength(3);
    expect(groups.find((g) => g.needsReview)?.entries).toHaveLength(1);
  });
  it("does not group a colon-containing film into a series", () => {
    const film = row("Show: The Movie");
    film.identity = {
      mediaType: "movie",
      tmdbId: 1,
      title: "Show: The Movie",
      runtimeMinutes: 110,
    };
    expect(groupNetflixRows([row("Show: Episode 1", 1), film])).toHaveLength(2);
  });
  it(
    "summarizes imported and skipped " + "records separately from review needs",
    () => {
      const rows = [
        row("Show: Episode 1", 1, 1, "already-imported"),
        row("Show: Episode 2", 1, 2, "needs-runtime"),
        { ...row("Show: Episode 3", 1, 3, "needs-match"), skip: true },
        row("Show: Episode 4", 1, 4, "queued"),
      ];
      expect(groupNetflixRows(rows)[0]).toMatchObject({
        imported: 1,
        queued: 1,
        needsReview: 1,
        skipped: 1,
        ready: 0,
      });
    },
  );
});
