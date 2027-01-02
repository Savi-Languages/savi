import { describe, expect, it } from "vitest";
import {
  cleanTitle,
  compareEpisodesLatestFirst,
  displayTitle,
  episodeLabel,
  episodeSubtitle,
  showGroups,
  showOf,
} from "./episodeDisplay";

describe("episodeSubtitle", () => {
  it("skips track names without dropping real episode titles", () => {
    for (const suffix of ["Netflix-ja", "Japanese-Netflix.srt"]) {
      expect(
        episodeSubtitle("S01E04", "Series-S01E04-" + suffix),
      ).toBeUndefined();
    }
    expect(episodeSubtitle("S01E04", "Series-S01E04-Netflix-and-Chill")).toBe(
      "Netflix-and-Chill",
    );
    expect(episodeSubtitle("S01E04", "Series S01E04 · 風の便り")).toBe(
      "風の便り",
    );
  });
});

describe("showOf", () => {
  it("prefers the daemon's verbatim show over the sanitized folder", () => {
    expect(
      showOf({
        id: "Go Live Your Way/S01E15 whatever",
        show: "Go! Live Your Way",
      }),
    ).toBe("Go! Live Your Way");
  });

  it("falls back to the id's folder component (Drive/legacy episodes)", () => {
    expect(showOf({ id: "Go Live Your Way/S01E15 whatever" })).toBe(
      "Go Live Your Way",
    );
    expect(showOf({ id: "x/y", show: null })).toBe("x");
  });

  it(
    "is null for flat ids and the Unknown " + "Show placeholder (either field)",
    () => {
      expect(showOf({ id: "ep1" })).toBeNull();
      expect(showOf({ id: "Unknown Show/Something" })).toBeNull();
      expect(showOf({ id: "ep1", show: "Unknown Show" })).toBeNull();
    },
  );
});

describe("cleanTitle", () => {
  it("strips the Netflix track-label + IMSC extension tail", () => {
    expect(
      cleanTitle(
        "S01E15 Episode 15 - es - Spanish (Latin America) [CC].nfimsc",
      ),
    ).toBe("S01E15 Episode 15");
  });

  it("strips a bare parenthesized language label with [CC]", () => {
    expect(cleanTitle("S02E03 The Heist (English) [CC]")).toBe(
      "S02E03 The Heist",
    );
  });

  it("leaves ordinary titles alone (dashes in real titles survive)", () => {
    expect(cleanTitle("Spider-Man - Into the Spider-Verse")).toBe(
      "Spider-Man - Into the Spider-Verse",
    );
  });

  it("falls back to the raw title when stripping would empty it", () => {
    expect(cleanTitle(" (English) [CC]")).toBe("(English) [CC]");
  });
});

describe("displayTitle", () => {
  it("formats a legacy subtitle filename without its capture tags", () => {
    const ep = { id: "flat", title: "Spider-Man_S01E04_Japanese_Netflix" };
    expect(displayTitle(ep)).toBe("Spider-Man S01E04");
    expect(episodeLabel(ep)).toBe("S01E04");
    expect(displayTitle({ ...ep, show: "Different" })).toBe("Different S01E04");
  });
  it("prefers '<Show> SxxEyy' when both are known", () => {
    expect(
      displayTitle({
        id:
          "Go Live Your Way/S01E15 Episode 15 - es - Spanish (Latin " +
          "America) [CC].nfimsc",
        title: "S01E15 Episode 15 - es - Spanish (Latin America) [CC].nfimsc",
      }),
    ).toBe("Go Live Your Way S01E15");
  });

  it("uses the verbatim show when the daemon supplies it", () => {
    expect(
      displayTitle({
        id: "Go Live Your Way/S01E15 Episode 15",
        title: "S01E15 Episode 15",
        show: "Go! Live Your Way",
      }),
    ).toBe("Go! Live Your Way S01E15");
  });

  it("joins show and a marker-less title with an em dash", () => {
    expect(
      displayTitle({
        id: "The Unbroken Voice/Sangre por sangre",
        title: "Sangre por sangre",
      }),
    ).toBe("The Unbroken Voice — Sangre por sangre");
  });

  it("avoids doubling the show when the title already starts with it", () => {
    expect(displayTitle({ id: "Dark/Dark", title: "Dark" })).toBe("Dark");
  });

  it("uses the cleaned title alone for flat/unknown-show ids", () => {
    expect(
      displayTitle({
        id: "Unknown Show/Go.Live.Your.Way.S01E01",
        title: "Go.Live.Your.Way.S01E01.WEBRip",
      }),
    ).toBe("Go.Live.Your.Way.S01E01.WEBRip");
  });
});

describe("showGroups", () => {
  it("keys by the stable showId so a renamed show stays one group", () => {
    // Same show captured under English and Spanish profile languages.
    const eps = [
      {
        id: "Go Live Your Way/S01E01",
        show: "Go! Live Your Way",
        showId: "netflix:80209013",
      },
      {
        id: "Go Vive a Tu Manera/S01E02",
        show: "Go! Vive a Tu Manera",
        showId: "netflix:80209013",
      },
    ];
    const groups = showGroups(eps);
    expect(groups.keyFor(eps[0])).toBe("netflix:80209013");
    expect(groups.keyFor(eps[1])).toBe("netflix:80209013");
    expect(groups.options).toHaveLength(1);
  });

  it(
    "aliases folder-keyed episodes (pre-showId, Drive) into the showId " +
      "group",
    () => {
      const withId = {
        id: "Go Live Your Way/S01E02",
        show: "Go! Live Your Way",
        showId: "netflix:80209013",
      };
      // captured before showId existed
      const legacy = { id: "Go Live Your Way/S01E01" };
      const groups = showGroups([withId, legacy]);
      expect(groups.keyFor(legacy)).toBe("netflix:80209013");
      expect(groups.options).toHaveLength(1);
      // verbatim label wins
      expect(groups.options[0][1]).toBe("Go! Live Your Way");
    },
  );

  it("falls back to folder keys for sites without a show id", () => {
    const eps = [
      { id: "Some Show/Ep1" },
      { id: "Some Show/Ep2" },
      { id: "Other Show/Ep1" },
    ];
    const groups = showGroups(eps);
    expect(groups.keyFor(eps[0])).toBe("Some Show");
    expect(groups.options.map(([, label]) => label)).toEqual([
      "Other Show",
      "Some Show",
    ]);
  });

  it("excludes flat/unknown-show episodes from grouping", () => {
    const groups = showGroups([{ id: "ep1" }, { id: "Unknown Show/x" }]);
    expect(groups.keyFor({ id: "ep1" })).toBeNull();
    expect(groups.options).toHaveLength(0);
  });
});

describe("labelFor (latest-read show name)", () => {
  // A show renamed by a profile-language switch: showId-bearing captures all
  // carry the fresh name (the daemon refreshes them at finish); stale names
  // survive only on pre-showId and Drive-only episodes.
  const fresh = {
    id: "Go Vive a tu Manera/S01E15",
    show: "Go! Vive a tu Manera",
    showId: "netflix:80209013",
  };
  // An older capture: its library folder keeps the pre-rename name (paths are
  // assigned once and never move) but its verbatim show was refreshed by the
  // daemon at the renaming capture's finish. It also bridges the old folder
  // into the showId group for store-less episodes.
  const bridge = {
    id: "Go Live Your Way/S01E02",
    show: "Go! Vive a tu Manera",
    showId: "netflix:80209013",
  };
  // pre-showId capture
  const stale = { id: "Go Live Your Way/S01E14", show: "Go! Live Your Way" };
  const driveOnly = { id: "Go Live Your Way/S01E01" }; // folder name only

  it(
    "gives every group member the fresh showId-bearing label, regardless of " +
      "order",
    () => {
      for (const eps of [
        [stale, driveOnly, bridge, fresh],
        [fresh, bridge, driveOnly, stale],
      ]) {
        const groups = showGroups(eps);
        expect(groups.labelFor(fresh)).toBe("Go! Vive a tu Manera");
        expect(groups.labelFor(stale)).toBe("Go! Vive a tu Manera");
        expect(groups.labelFor(driveOnly)).toBe("Go! Vive a tu Manera");
        expect(groups.options).toHaveLength(1);
      }
    },
  );

  it("renders renamed rows uniformly via the displayTitle override", () => {
    const groups = showGroups([fresh, bridge, driveOnly]);
    const title = displayTitle(
      {
        ...driveOnly,
        title: "S01E01 Episode 1 - es - Spanish (Latin America) [CC].nfimsc",
      },
      groups.labelFor(driveOnly),
    );
    expect(title).toBe("Go! Vive a tu Manera S01E01");
  });

  it(
    "is null for ungrouped episodes and override falls back to the " +
      "episode's own show",
    () => {
      const groups = showGroups([fresh]);
      expect(groups.labelFor({ id: "flat-episode" })).toBeNull();
      expect(
        displayTitle(
          { id: "X/S01E02", title: "S01E02", show: "X Files" },
          null,
        ),
      ).toBe("X Files S01E02");
    },
  );
});

describe("episodeLabel", () => {
  it("reduces to the season/episode marker inside a show", () => {
    expect(
      episodeLabel({
        id: "GO Vive a tu manera/S01E11",
        title: "GO! Vive a tu manera S01E11",
      }),
    ).toBe("S01E11");
  });

  it("strips cruft before finding the marker", () => {
    expect(
      episodeLabel({
        id: "Show/S01E15",
        title: "S01E15 Episode 15 - es - Spanish (Latin America) [CC].nfimsc",
      }),
    ).toBe("S01E15");
  });

  it("drops a leading show prefix when there is no marker", () => {
    expect(
      episodeLabel({
        id: "Dark/Secrets",
        title: "Dark — Secrets",
        show: "Dark",
      }),
    ).toBe("Secrets");
  });

  it("never returns empty — a title that IS the show name stays put", () => {
    expect(episodeLabel({ id: "Dark/Dark", title: "Dark", show: "Dark" })).toBe(
      "Dark",
    );
  });
});

describe("compareEpisodesLatestFirst", () => {
  const ep = (id: string, title: string, createdAtMs?: number | null) => ({
    id,
    title,
    createdAtMs,
  });

  it("orders by episode number, newest first, regardless of file dates", () => {
    // The regression that prompted this: sidecar mtimes move on rebuilds and
    // Drive restores, which wedged S02E10 between S02E07 and S02E08.
    const list = [
      ep("s/e07", "GO! Vive a tu manera S02E07", 500),
      // older FILE, later episode
      ep("s/e10", "GO! Vive a tu manera S02E10", 450),
      ep("s/e08", "GO! Vive a tu manera S02E08", 900),
    ];
    list.sort(compareEpisodesLatestFirst);
    expect(list.map((e) => e.title)).toEqual([
      "GO! Vive a tu manera S02E10",
      "GO! Vive a tu manera S02E08",
      "GO! Vive a tu manera S02E07",
    ]);
  });

  it("later seasons come first", () => {
    const list = [
      ep("s/a", "S01E10", 1),
      ep("s/b", "S02E01", 2),
      ep("s/c", "S01E09", 3),
    ];
    list.sort(compareEpisodesLatestFirst);
    expect(list.map((e) => e.title)).toEqual(["S02E01", "S01E10", "S01E09"]);
  });

  it("parses the marker out of cruft-laden titles", () => {
    const list = [
      ep(
        "s/e2",
        "S01E02 Episode 2 - es - Spanish (Latin America) [CC].nfimsc",
        1,
      ),
      ep("s/e11", "S01E11 - es - Spanish [CC].nfimsc", 2),
    ];
    list.sort(compareEpisodesLatestFirst);
    expect(list[0].title).toContain("S01E11");
  });

  it(
    "markerless episodes sort after numbered ones, " + "newest capture first",
    () => {
      const list = [
        ep("s/x", "Especial de Navidad", 100),
        ep("s/e1", "S01E01", null),
        ep("s/y", "Detrás de cámaras", 900),
      ];
      list.sort(compareEpisodesLatestFirst);
      expect(list.map((e) => e.title)).toEqual([
        "S01E01",
        "Detrás de cámaras",
        "Especial de Navidad",
      ]);
    },
  );

  it("undated markerless episodes sort last, deterministically", () => {
    const list = [ep("s/alpha", "Alpha", null), ep("s/beta", "Beta", 100)];
    list.sort(compareEpisodesLatestFirst);
    expect(list.map((e) => e.id)).toEqual(["s/beta", "s/alpha"]);
  });
});
