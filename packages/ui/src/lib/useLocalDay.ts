import { useEffect, useState } from "react";
import { currentTimeZone, startOfLocalDay } from "./localDays";

function localDay() {
  const timeZone = currentTimeZone();
  return { timeZone, start: startOfLocalDay(Date.now(), timeZone) };
}

/** Keep an open daily report current across midnight and device sleep. */
export function useLocalDay() {
  const [day, setDay] = useState(localDay);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const sync = () => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      const next = localDay();
      setDay((old) =>
        next.start === old.start && next.timeZone === old.timeZone ? old : next,
      );
      const end = startOfLocalDay(next.start, next.timeZone, 1);
      timer = setTimeout(sync, Math.max(1, end - Date.now()));
    };
    sync();
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  return day;
}
