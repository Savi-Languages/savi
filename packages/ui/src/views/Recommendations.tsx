import { evaluateSample } from "../lib/recommendationSample";
import { normalizedBuckets } from "../lib/vocabularyBuckets";
import { withRequestTimeout } from "../lib/requestTimeout";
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
  includeSaved: true,
};
const fields = [
  ["format", "Default format", ["all", "shows", "movies", "books"], ""],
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
    if (typeof value.includeSaved === "boolean")
      prefs.includeSaved = value.includeSaved;
  } catch {
    // Unreadable or missing device preferences leave the defaults in place.
  }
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
          Include saved titles
          <small>Show your library alongside catalog search.</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={value.includeSaved}
          onChange={(e) => change({ includeSaved: e.target.checked })}
        />
      </label>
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
type PickScore = ReturnType<typeof evaluateSample>;
type Sample = Awaited<ReturnType<ReadingRepository["recommendationSample"]>>;
type Ranked = {
  books: ReadingSummary[];
  revision: number;
  lang: string;
  scores: Map<string, PickScore>;
  profile?: ReadonlyMap<string, string>;
  checking: boolean;
};
export function useScores(
  books: ReadingSummary[],
  lang: string,
  revision: number,
) {
  const [ranked, set] = useState<Ranked>();
  useEffect(() => {
    if (!books.length) return;
    let active = true;
    const repo = new ReadingRepository();
    const prefs = preferences(lang);
    async function rank() {
      const knowledge = withRequestTimeout(() => api.wordsBuckets(lang))
        .then((r) => normalizedBuckets(r, true))
        .catch(() => undefined);
      const samples = new Map<string, Sample>();
      for (const b of books) {
        if (!active || repo.scope !== readingAccountScope()) return;
        const sample = await repo
          .recommendationSample(b.id, b.progress.sentence)
          .catch(() => ({ words: new Set<string>(), speed: 0 }));
        samples.set(b.id, sample);
      }
      function publish(checking: boolean, index?: Map<string, string>) {
        if (!active || repo.scope !== readingAccountScope()) return;
        const scores = new Map<string, PickScore>();
        for (const [id, sample] of samples)
          scores.set(id, evaluateSample(sample, index, prefs));
        set({ books, lang, revision, scores, checking, profile: index });
      }
      // Local timing stays usable while the vocabulary service is pending.
      publish(true);
      publish(false, await knowledge);
    }
    void rank().catch(() => {
      // Scope checks throw on sign-out. Discard that learner's results.
    });
    return () => {
      active = false;
    };
  }, [books, lang, revision]);
  const current =
    ranked?.books === books &&
    ranked.lang === lang &&
    ranked.revision === revision
      ? ranked
      : undefined;
  return {
    scores: current?.scores ?? new Map<string, PickScore>(),
    profile: current?.profile,
    sampling: books.length > 0 && !current,
    checking: books.length > 0 && (current?.checking ?? true),
  };
}
