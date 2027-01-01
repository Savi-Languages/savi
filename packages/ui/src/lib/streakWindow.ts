import {
  currentStreak,
  foldToLocalDays,
  localDayOf,
  startOfLocalDay,
  type EngagementBucket,
  type LocalDay,
} from "./localDays";

export type WindowResult = {
  reading?: ReadonlyMap<string, number>;
  days: LocalDay[];
  current: number;
  lowerBound: boolean;
  olderUnavailable?: boolean;
  cachedStreak?: boolean;
};

// The caller supplies a snapshot for this account, language and local day.
// A fresh gap always beats a previously measured uninterrupted run.
export function retainOlderHistory(
  fresh: WindowResult,
  previous?: WindowResult,
): WindowResult {
  if (
    !fresh.olderUnavailable ||
    !previous ||
    previous.days.at(-1)?.day !== fresh.days.at(-1)?.day ||
    previous.current < fresh.days.length ||
    (previous.current === fresh.days.length && previous.lowerBound)
  )
    return fresh;
  return {
    ...fresh,
    current: previous.current,
    lowerBound: previous.lowerBound,
    cachedStreak: true,
  };
}

export async function streakWindow(
  start: number,
  zone: string,
  read: (from: number, to: number) => Promise<EngagementBucket[]>,
): Promise<WindowResult> {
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
      return { days, current, lowerBound, olderUnavailable: true };
    }
  }
  return { days, current, lowerBound };
}
