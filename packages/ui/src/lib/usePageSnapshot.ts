import { useCallback, useState } from "react";
import { readingAccountScope } from "./readingRepository";
// Render the last successful response immediately while the owning view
// revalidates. No persistent data, no sharing between accounts or queries.
const pages = new Map<string, { time: number; value: unknown }>();
let generation = 0;
export function clearPageSnapshots() {
  generation++;
  pages.clear();
}
export function usePageSnapshot<T>(name: string, initial: T) {
  let key = name;
  let signedIn = false;
  try {
    key = JSON.stringify([readingAccountScope(), name]);
    signedIn = true;
  } catch {
    /* Signed out. */
  }
  const session = generation;
  const [state, set] = useState<{ key: string; value: T }>();
  const cached = signedIn ? pages.get(key) : undefined;
  const hit = cached !== undefined && Date.now() - cached.time < 300000;
  const value =
    state?.key === key ? state.value : hit ? (cached.value as T) : initial;
  const update = useCallback(
    (next: T) => {
      if (signedIn && session === generation) {
        pages.delete(key);
        if (next !== undefined && next !== null)
          pages.set(key, { time: Date.now(), value: next });
        if (pages.size > 48) pages.delete(pages.keys().next().value!);
      }
      set({ key, value: next });
    },
    [key, signedIn, session],
  );
  return [value, update, hit] as const;
}
