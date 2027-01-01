import {
  latestEpisodeReadings,
  readingDigest,
  readingTitleKey,
} from "./episodeReading";
import { readingRecallAfter } from "./episodeRecall";
import { matchesLanguage } from "./languageTag";
import { learnerKey } from "./localEvidence";
import {
  planComparison,
  type DifficultyRating,
  type FollowUp,
  type Prediction,
} from "./pickOutcomes";
import type { ReadingSummary } from "./reading";
import {
  readingAccountScope,
  ReadingRepository,
  withReadingLock,
} from "./readingRepository";

type Title = { id: string; digest: string; rating?: FollowUp["rating"] };
type Tracked = Prediction & { started: number; titles: [Title, Title] };
type Result = FollowUp & { book: ReadingSummary };
type Checked = Tracked & { outcomes: [Result, Result] };
type Scores = ReadonlyMap<string, { score: number; familiar?: number }>;
export const pairLimit = 12;

function validate(pairs: Tracked[], now: number) {
  if (!Array.isArray(pairs) || pairs.length > pairLimit) throw Error();
  const seen = new Set<string>();
  for (const { started, recommended, coverage, titles } of pairs) {
    if (
      !Number.isSafeInteger(started) ||
      started <= 0 ||
      started > now ||
      ![0, 1].includes(recommended) ||
      ![0, 1].includes(coverage) ||
      !Array.isArray(titles) ||
      titles.length !== 2
    )
      throw Error();
    for (const { id, digest, rating } of titles) {
      if (
        typeof id !== "string" ||
        !id ||
        seen.has(id) ||
        typeof digest !== "string" ||
        !/^[a-f0-9]{64}$/.test(digest)
      )
        throw Error();
      if (
        rating !== undefined &&
        (!["easy", "right", "hard"].includes(rating.value) ||
          !Number.isSafeInteger(rating.at) ||
          rating.at <= started ||
          rating.at > now)
      )
        throw Error();
      seen.add(id);
    }
  }
  return pairs;
}

export function nextPickPair(
  items: ReadingSummary[],
  scores: Scores,
  saved: Tracked[],
) {
  const used = new Set(saved.flatMap((pair) => pair.titles.map((t) => t.id)));
  // If every row ties the first on one measure, two rows that tie it
  // on opposite measures can still form a pair. Keep one of each.
  let first: ReadingSummary | undefined;
  let sameScore: ReadingSummary | undefined;
  let sameCoverage: ReadingSummary | undefined;
  for (const row of items) {
    const score = scores.get(row.id);
    if (used.has(row.id) || score?.familiar === undefined) continue;
    if (!first) first = row;
    else {
      const original = scores.get(first.id)!;
      const prediction = planComparison(original, score);
      if (prediction) return { first, second: row, prediction };
      if (score.score !== original.score) sameCoverage ??= row;
      if (score.familiar !== original.familiar) sameScore ??= row;
    }
  }
  if (!sameScore || !sameCoverage) return;
  const prediction = planComparison(
    scores.get(sameScore.id),
    scores.get(sameCoverage.id),
  );
  if (prediction) return { first: sameScore, second: sameCoverage, prediction };
}

export function canRate(book: ReadingSummary, started: number, now: number) {
  const at = book.progress.lastReadAtMs;
  return (
    at !== undefined && Number.isSafeInteger(at) && at > started && at <= now
  );
}

// Only open local documents after the learner requests a check. Reading
// progress and vocabulary may change, so neither is part of the identity.
export async function openPickChecks(
  scope: string,
  lang: string,
  books: ReadingSummary[],
  hidden: ReadonlySet<string>,
  signal: AbortSignal,
) {
  const repo = new ReadingRepository(scope);
  const owner = learnerKey();
  const key = JSON.stringify(["soak.picks.checks.1", scope, lang]);
  function guard() {
    if (
      signal.aborted ||
      !owner ||
      learnerKey() !== owner ||
      scope !== readingAccountScope()
    )
      throw Error();
  }
  guard();
  const raw = localStorage.getItem(key);
  const now = Date.now();
  const saved = validate(JSON.parse(raw ?? "[]"), now);
  const current = latestEpisodeReadings(
    books.filter((b) => matchesLanguage(b.lang, lang)),
  );
  const visible = new Map(
    current
      .filter((b) => !b.progress.archived && !hidden.has(readingTitleKey(b)))
      .map((b) => [b.id, b]),
  );
  async function copy(id: string) {
    guard();
    const book = visible.get(id);
    if (!book) return;
    const doc = await repo.cachedDocument(id);
    if (
      !doc ||
      doc.id !== id ||
      doc.lang !== book.lang ||
      doc.sentences.length !== book.sentenceCount ||
      doc.source?.episodeKey !== book.source?.episodeKey ||
      doc.source?.sidecarHash !== book.source?.sidecarHash
    )
      return;
    const digest = await readingDigest([
      doc.lang,
      doc.source?.episodeKey,
      doc.source?.sidecarHash,
      doc.sentences.map((s) => [
        s.text,
        s.sourceCue?.index,
        s.startMs,
        s.endMs,
      ]),
    ]);
    guard();
    return { doc, book, digest };
  }
  async function follow(title: Title, started: number) {
    const local = await copy(title.id);
    if (!local || local.digest !== title.digest || !owner) return;
    const recall = await readingRecallAfter(owner, local.doc, started, now);
    return { book: local.book, rating: title.rating, recall };
  }
  const checked: Checked[] = [];
  for (const pair of saved) {
    const a = await follow(pair.titles[0], pair.started);
    const b = await follow(pair.titles[1], pair.started);
    if (a && b) checked.push({ ...pair, outcomes: [a, b] });
  }
  guard();

  function save(pairs: Tracked[]) {
    return withReadingLock(key, async () => {
      guard();
      if (raw !== localStorage.getItem(key)) throw Error();
      if (pairs.length)
        localStorage.setItem(key, JSON.stringify(validate(pairs, Date.now())));
      else localStorage.removeItem(key);
    });
  }
  return {
    checked,
    saved,
    now,
    clear: () => save([]),
    async track(pair: NonNullable<ReturnType<typeof nextPickPair>>) {
      const keys = async (book: ReadingSummary) => {
        const local = await copy(book.id);
        if (!local || local.book.progress.finished) throw Error();
        return { id: book.id, digest: local.digest };
      };
      const titles: [Title, Title] = [
        await keys(pair.first),
        await keys(pair.second),
      ];
      await save([
        { ...pair.prediction, titles, started: Date.now() },
        ...saved,
      ]);
    },
    async rate(id: string, value: DifficultyRating) {
      const at = Date.now();
      const pair = saved.find((p) => p.titles.some((t) => t.id === id));
      const title = pair?.titles.find((t) => t.id === id);
      const local = await copy(id);
      if (
        !pair ||
        !title ||
        title.rating ||
        !local ||
        local.digest !== title.digest ||
        !canRate(local.book, pair.started, at)
      )
        throw Error();
      const next = structuredClone(saved);
      next[saved.indexOf(pair)].titles[pair.titles.indexOf(title)].rating = {
        value,
        at,
      };
      await save(next);
    },
  };
}
