import {
  currentStreak,
  foldToLocalDays,
  localDayOf,
  startOfLocalDay,
  type EngagementBucket,
  type LocalDay,
} from "./localDays";

export type WindowResult = {
  days: LocalDay[];
  current: number;
  lowerBound: boolean;
};
export async function streakWindow(
  start: number,
  zone: string,
  read: (from: number, to: number) => Promise<EngagementBucket[]>,
) {
  const today = localDayOf(start, zone);
  const end = startOfLocalDay(start, zone, 1);
  const from = startOfLocalDay(start, zone, -89);
  async function load(left: number, right: number) {
    const rows = await read(left, right);
    return foldToLocalDays(
      rows.filter((b) => b.bucketStartMs >= left && b.bucketStartMs < right),
      { timeZone: zone, fillFrom: left, fillTo: right },
    );
  }
  const days = await load(from, end);
  let current = currentStreak(days, today);
  let lowerBound = current === days.length;
  if (lowerBound) {
    try {
      const older = await load(startOfLocalDay(from, zone, -640), from);
      current = currentStreak([...older, ...days], today);
      lowerBound = current === older.length + days.length;
    } catch {
      /* Preserve the directly measured lower bound. */
    }
  }
  return { days, current, lowerBound };
}
