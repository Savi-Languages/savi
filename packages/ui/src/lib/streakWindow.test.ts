import { expect, it, vi } from "vitest";
import { localDaysBetween } from "./localDays";
import { streakWindow } from "./streakWindow";
const today = Date.UTC(2026, 8, 30);
const day = 86400000;
const active = (ms: number) => ({
  bucketStartMs: ms,
  kind: "watch" as const,
  engagedMs: 1200,
});
const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => active(today - day * i));
it("counts a longer run without changing the 90 day calendar or double counting the boundary", async () => {
  const read = vi.fn(async () => rows(103));
  const r = await streakWindow(today, "UTC", read);
  expect(r.days.length).toBe(90);
  expect(r.current).toBe(103);
  expect(r.lowerBound).toBe(false);
  expect(read).toHaveBeenCalledTimes(2);
});
it("keeps an honest lower bound and distinguishes empty from unavailable", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce(rows(90))
    .mockRejectedValue(Error("offline"));
  expect(await streakWindow(today, "UTC", read)).toMatchObject({
    current: 90,
    lowerBound: true,
  });
  await expect(streakWindow(today, "UTC", read)).rejects.toThrow("offline");
  expect((await streakWindow(today, "UTC", async () => [])).current).toBe(0);
});
it("uses local dates across a spring clock change", async () => {
  const start = Date.parse("2026-03-10T00:00:00-04:00");
  const zone = "America/New_York";
  const r = await streakWindow(start, zone, async (a, b) => {
    expect(localDaysBetween(a, b, zone)).toHaveLength(90);
    return ["07", "08", "09", "10"].map((d) =>
      active(Date.parse("2026-03-" + d + "T18:00Z")),
    );
  });
  expect(r.current).toBe(4);
  expect(new Set(r.days.map((d) => d.day)).size).toBe(90);
});
