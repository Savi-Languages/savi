import { describe, expect, it } from "vitest";
import {
  parseNetflixCsv,
  dateParts,
  buildImportedSessions,
  importRowId,
  classifyImport,
  importAccount,
  type NetflixRow,
} from "./netflixImport";
const row: NetflixRow = {
  title: "Dark: Season 1: Episode 2",
  date: "2026-09-01",
  ordinal: 0,
  line: 2,
};
const identity = {
  mediaType: "tv" as const,
  tmdbId: 70523,
  season: 1,
  episode: 2,
  title: "Dark",
  runtimeMinutes: 51,
};
const options = {
  account: "user-one",
  profile: "Ishaq",
  lang: "ja",
  timeZone: "America/Los_Angeles",
  now: Date.UTC(2026, 8, 4),
};
describe("Netflix CSV", () => {
  it(
    "handles UTF8 BOM, CRLF, commas, escaped quotes and quoted multiline " +
      "titles",
    () => {
      const parsed = parseNetflixCsv(
        '\uFEFFTitle,Date\r\n"A, \"\"B\"\"",9/1/26\r\n"A\nB",9/2/26\r\n',
        "mdy",
      );
      expect(parsed.errors).toEqual([]);
      expect(parsed.rows.map((r) => r.title)).toEqual(['A, "B"', "A\nB"]);
      expect(parsed.rows[0].date).toBe("2026-09-01");
    },
  );
  it(
    "rejects malformed CSV, unsupported headers and impossible dates " +
      "without dropping rows",
    () => {
      expect(() =>
        parseNetflixCsv('Title,Date\n"unclosed,9/1/26', "mdy"),
      ).toThrow();
      expect(() => parseNetflixCsv("Name,Date\nA,9/1/26", "mdy")).toThrow();
      const p = parseNetflixCsv("Title,Date\nA,2/30/26\nB,9/1/26", "mdy");
      expect(p.errors).toHaveLength(1);
      expect(p.rows).toHaveLength(1);
      expect(dateParts("1/9/26", "dmy")).toBe("2026-09-01");
      expect(dateParts("2026-09-01", "ymd")).toBe("2026-09-01");
    },
  );
  it("reports incomplete and non-decimal dates in the CSV preview", () => {
    const dates = ["9/1/", "9/1/0000", "0x9/1/26", "9/1/20260"];
    const csv = [
      "Title,Date",
      ...dates.map((date) => "Invalid," + date),
      "Valid,9/1/00",
    ].join("\n");
    const result = parseNetflixCsv(csv, "mdy");
    expect(result.errors.map((error) => error.line)).toEqual([2, 3, 4, 5]);
    expect(result.rows.map((record) => record.date)).toEqual(["2000-09-01"]);
  });

  it(
    "numbers duplicates per title/date so prepended unrelated rows never " +
      "change IDs",
    async () => {
      const a = parseNetflixCsv("Title,Date\nA,9/1/26\nA,9/1/26", "mdy").rows;
      const b = parseNetflixCsv(
        "Title,Date\nB,9/2/26\nA,9/1/26\nA,9/1/26",
        "mdy",
      ).rows;
      expect(a.map((r) => r.ordinal)).toEqual([0, 1]);
      expect(await importRowId(a[1], options)).toBe(
        await importRowId(b[2], options),
      );
      expect(await importRowId(a[0], options)).not.toBe(
        await importRowId(a[1], options),
      );
      expect(await importRowId(a[0], options)).not.toBe(
        await importRowId(a[0], { ...options, account: "other" }),
      );
      expect(await importRowId(a[0], options)).not.toBe(
        await importRowId(a[0], { ...options, profile: "Leon" }),
      );
    },
  );
  it(
    "chunks runtime into <=5 minute immutable sessions without inventing " +
      "speech",
    async () => {
      const sessions = await buildImportedSessions(row, identity, options);
      expect(sessions).toHaveLength(11);
      expect(sessions.reduce((n, s) => n + s.engagedMs, 0)).toBe(51 * 60_000);
      expect(
        sessions.every(
          (s) =>
            s.engagedMs <= 300_000 &&
            s.speakingMs === undefined &&
            s.spokenTokenCount === undefined,
        ),
      ).toBe(true);
      expect(
        sessions.every(
          (s) =>
            s.tzOffsetMin === -420 && s.startedAtMs === sessions[0].startedAtMs,
        ),
      ).toBe(true);
      expect(
        sessions.every((s) =>
          s.source?.startsWith("import:netflix:70523:S1E2:"),
        ),
      ).toBe(true);
      expect(sessions[0].id).toMatch(/^[0-9a-f-]{14}5[0-9a-f-]{21}$/);
      expect(await buildImportedSessions(row, identity, options)).toEqual(
        sessions,
      );
    },
  );
  it(
    "keeps a >4h film on its single date " +
      "and handles historical DST offsets",
    async () => {
      const winter = await buildImportedSessions(
        { ...row, date: "2026-01-01" },
        {
          mediaType: "movie",
          tmdbId: 1,
          title: "Long film",
          runtimeMinutes: 300,
        },
        options,
      );
      expect(new Set(winter.map((s) => s.startedAtMs)).size).toBe(1);
      expect(winter[0].tzOffsetMin).toBe(-480);
      await expect(
        buildImportedSessions(
          row,
          { ...identity, runtimeMinutes: null },
          options,
        ),
      ).rejects.toThrow(/runtime/i);
      await expect(
        buildImportedSessions(
          { ...row, date: "2030-01-01" },
          identity,
          options,
        ),
      ).rejects.toThrow(/future/i);
    },
  );
  it(
    "dedupes by row ID, " + "never guesses unknown captured identities",
    async () => {
      const sessions = await buildImportedSessions(row, identity, options);
      const pending = new Set([`netflix:${await importRowId(row, options)}`]);
      expect(await classifyImport(row, null, [], {}, options, pending)).toBe(
        "queued",
      );
      expect(
        await classifyImport(row, null, sessions, {}, options, pending),
      ).toBe("already-imported");
      expect(await classifyImport(row, identity, sessions, {}, options)).toBe(
        "already-imported",
      );
      expect(await classifyImport(row, null, sessions, {}, options)).toBe(
        "already-imported",
      );
      expect(
        await classifyImport(
          { ...row, date: "2030-01-01" },
          identity,
          [],
          {},
          options,
        ),
      ).toBe("future-date");
      expect(
        await classifyImport(
          row,
          { ...identity, runtimeMinutes: 1441 },
          [],
          {},
          options,
        ),
      ).toBe("needs-runtime");
      const captured = [
        { ...sessions[0], id: "capture", source: "watch:netflix:123" },
      ];
      expect(
        await classifyImport(
          row,
          identity,
          captured,
          { "netflix:123": identity },
          options,
        ),
      ).toBe("already-captured");
      expect(await classifyImport(row, identity, captured, {}, options)).toBe(
        "needs-capture-match",
      );
      expect(
        await classifyImport(
          { ...row, date: "2026-09-02" },
          identity,
          captured,
          { "netflix:123": identity },
          options,
        ),
      ).toBe("needs-capture-match");
      expect(await classifyImport(row, null, [], {}, options)).toBe(
        "needs-match",
      );
    },
  );
  it("uses authenticated subject rather than rotating JWT bytes", () => {
    expect(importAccount("dev:ishaq")).toBe("ishaq");
    expect(() => importAccount("")).toThrow(/sign in/i);
  });
});
