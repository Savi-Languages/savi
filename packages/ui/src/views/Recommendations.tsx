import { matchesLanguage } from "../lib/languageTag";
import { useEffect, useState } from "react";
import {
  readingAccountScope,
  ReadingRepository,
} from "../lib/readingRepository";
import { useAppLang } from "../lib/appLang";
import { navigate } from "../lib/navigation";
import { api } from "../lib/instances";
import type { ReadingSummary } from "../lib/reading";
import "../coast/recommendations.css";
const defaults = {
  format: "all",
  difficulty: "Balanced",
  pace: "Any speed",
  practice: true,
};
const fields = [
  ["format", "Default format", ["all", "shows", "books"], ""],
  [
    "difficulty",
    "Difficulty",
    ["Comfortable", "Balanced", "Challenging"],
    "Comfortable favors familiar words. Challenging introduces more new ones.",
  ],
  ["pace", "Speaking pace", ["Any speed", "Slower", "Faster"], ""],
] as const;
const key = (lang: string) =>
  "soak.picks." + readingAccountScope() + "." + lang;
export function preferences(lang: string) {
  const prefs = { ...defaults };
  try {
    const value = JSON.parse(localStorage.getItem(key(lang)) || "{}");
    for (const [name, , options] of fields)
      if (options.some((v) => v === value[name])) prefs[name] = value[name];
    if (typeof value.practice === "boolean") prefs.practice = value.practice;
  } catch {}
  return prefs;
}
export default function Recommendations({ done }: { done?: () => void }) {
  const lang = useAppLang();
  const [value, set] = useState(() => preferences(lang));
  const [issue, fail] = useState(false);
  function change(patch: Partial<typeof defaults>) {
    const next = { ...value, ...patch };
    try {
      localStorage.setItem(key(lang), JSON.stringify(next));
      fail(false);
    } catch {
      fail(true);
    }
    set(next);
  }
  return (
    <div className="pick-settings">
      <p>
        Choose what you’d like to hear next. These preferences change the order
        of your picks in Discover.
      </p>
      {fields.map(([name, title, options, hint]) => (
        <label key={name}>
          <span>
            {title}
            {hint && <small>{hint}</small>}
          </span>
          <select
            aria-label={title}
            value={value[name]}
            onChange={(e) => change({ [name]: e.target.value })}
          >
            {options.map((v) => (
              <option key={v} value={v}>
                {v === "all" ? "All formats" : v[0].toUpperCase() + v.slice(1)}
              </option>
            ))}
          </select>
        </label>
      ))}
      <label>
        <span>
          Practice saved words
          <small>Favor titles that include words you’re learning.</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={value.practice}
          onChange={(e) => change({ practice: e.target.checked })}
        />
      </label>
      {issue && (
        <p role="alert">Could not save these preferences on this device.</p>
      )}
      <div>
        <button
          data-picks=""
          onClick={() =>
            done ? done() : navigate({ page: "media", picks: true })
          }
        >
          See my picks
        </button>
        <button onClick={() => change(defaults)}>Reset</button>
      </div>
      <h3>How picks work</h3>
      <p>
        Soak samples passages saved on this device and compares them with your
        vocabulary. When timing is available, it estimates the speaking pace.
        Hiding a pick leaves your library intact.
      </p>
    </div>
  );
}
type PickScore = {
  score: number;
  familiar?: number;
  pace?: number;
  learning: number;
};
export function useScores(
  books: ReadingSummary[] | undefined,
  lang: string,
  revision: number,
) {
  const [scores, set] = useState(new Map<string, PickScore>());
  useEffect(() => {
    let active = true;
    const repo = new ReadingRepository();
    const prefs = preferences(lang);
    async function rank() {
      const index = await api
        .wordsBuckets(lang)
        .then((r) => r.buckets)
        .catch(() => ({}) as Record<string, string>);
      const points = new Map<string, PickScore>();
      for (const b of books ?? []) {
        if (!active || repo.scope !== readingAccountScope()) return;
        if (
          b.progress.archived ||
          b.progress.finished ||
          !matchesLanguage(b.lang, lang)
        )
          continue;
        const sample = await repo.recommendationSample(b.id);
        let score = 0,
          seen = 0,
          known = 0,
          learning = 0;
        for (const word of sample.words) {
          if (index[word]) seen++;
          if (index[word] === "known") known++;
          if (index[word] === "word_box") learning++;
        }
        if (prefs.practice) score += Math.min(learning, 5);
        if (seen && prefs.difficulty !== "Balanced")
          score +=
            (prefs.difficulty === "Comfortable" ? known : seen - known) / seen;
        if (sample.speed && prefs.pace !== "Any speed")
          score +=
            (prefs.pace === "Faster" ? 1 : -1) *
            Math.min(1, sample.speed / 240);
        points.set(b.id, {
          score,
          learning,
          familiar: seen
            ? Math.round((known * 100) / sample.words.size)
            : undefined,
          pace: sample.speed ? Math.round(sample.speed) : undefined,
        });
      }
      if (active && repo.scope === readingAccountScope()) set(points);
    }
    if (books?.length) void rank().catch(() => {});
    return () => {
      active = false;
    };
  }, [books, lang, revision]);
  return scores;
}
