import { mergeLibrary, type LibraryEpisode } from "./driveLibrary";
import { nativeEpisodeDownloads } from "./episodeDownloads";
import {
  episodeSidecarDigest,
  latestEpisodeReadings,
  readingEpisodeKey,
} from "./episodeReading";
import { prepareEpisodeReading } from "./episodeReadingLibrary";
import { daemonApi } from "./instances";
import { matchesLanguage, matchesTrackLanguage } from "./languageTag";
import { computerLibrary } from "./libraryReads";
import {
  hasAudioTiming,
  samePassageTiming,
  type ReadingSummary,
  type ReadingDocument,
} from "./reading";
import { ReadingRepository, readingAccountScope } from "./readingRepository";
import { ReadingStudyCache } from "./readingStudyCache";
import { indexPassage, type Passage } from "./transcriptSearch";
import type { AnnotatedToken } from "./types";

export interface PassageSource {
  id: string;
  title: string;
  bookId?: string;
  sidecarHash?: string;
  episode?: LibraryEpisode;
  lines: Passage[];
  known?: ReadonlySet<string>;
}

export function indexDocument(
  doc: ReadingDocument,
  translations: ReadonlyMap<number, string>,
  tokens?: ReadonlyMap<number, AnnotatedToken[]>,
): PassageSource {
  return {
    id: doc.source?.episodeKey ?? doc.id,
    title: doc.title,
    bookId: doc.id,
    sidecarHash: doc.source?.sidecarHash,
    lines: doc.sentences.map((line, index) =>
      indexPassage(
        line,
        index,
        doc.lang,
        tokens?.get(line.sourceCue?.index ?? index),
        translations.get(index),
      ),
    ),
  };
}

export async function localPassages(
  repository: ReadingRepository,
  books: ReadingSummary[],
  lang: string,
  signal: AbortSignal,
) {
  const sources = new Map<string, PassageSource>();
  const check = () => {
    signal.throwIfAborted();
    if (readingAccountScope() !== repository.scope)
      throw Error("Account changed. Reopen Search.");
  };
  check();
  let incomplete = false;
  const cache = new ReadingStudyCache(repository);
  const [translations, meanings] = await Promise.all([
    cache.translationIndex().catch(() => {
      incomplete = true;
      return () => new Map<number, string>();
    }),
    cache.dictionaryMeanings(lang).catch(() => {
      incomplete = true;
      return new Map<string, string[]>();
    }),
  ]);
  check();
  const catalog = latestEpisodeReadings(
    books.filter((b) => matchesLanguage(b.lang, lang)),
  );
  const archived = new Set(
    catalog
      .filter((b) => b.progress.archived)
      .map((b) => b.source?.episodeKey ?? b.id),
  );
  for (const book of catalog) {
    check();
    if (book.progress.archived) continue;
    const doc = await repository.cachedDocument(book.id);
    if (!doc || !matchesLanguage(doc.lang, lang)) continue;
    const source = indexDocument(doc, translations(doc));
    sources.set(source.id, source);
  }

  // Only enumerate device copies. A Drive listing would read unsaved
  // transcripts over the network simply because someone opened Search.
  check();
  const [local, saved] = await Promise.allSettled([
    daemonApi.hasBaseUrl
      ? computerLibrary()
      : Promise.resolve({ episodes: [] }),
    nativeEpisodeDownloads()?.list?.() ?? Promise.resolve([]),
  ]);
  incomplete ||= local.status === "rejected" || saved.status === "rejected";
  const episodes = mergeLibrary(
    local.status === "fulfilled" ? local.value.episodes : [],
    saved.status === "fulfilled" ? saved.value : [],
  );
  for (const episode of episodes) {
    check();
    const id = readingEpisodeKey(episode);
    if (!matchesLanguage(episode.lang, lang) || archived.has(id)) continue;
    try {
      const data =
        episode.source === "daemon"
          ? await daemonApi.getSidecar(episode.id)
          : await nativeEpisodeDownloads()?.savedSidecar?.(episode);
      if (!data) {
        incomplete = true;
        continue;
      }
      check();
      if (!matchesLanguage(data.lang, lang)) continue;
      const analysis =
        episode.source === "daemon"
          ? await daemonApi.getAnnotated(episode.id).catch(() => undefined)
          : undefined;
      check();
      const analyzed =
        analysis &&
        Array.isArray(analysis.lines) &&
        (analysis.lang == null || typeof analysis.lang === "string") &&
        matchesTrackLanguage(analysis.lang, data.lang)
          ? analysis
          : undefined;
      const tokens = new Map<number, AnnotatedToken[]>();
      const known = new Set<string>();
      if (analyzed) {
        const current = new Map(
          data.lines.map((line) => [line.index, line.text]),
        );
        for (const row of analyzed.lines) {
          if (
            !Array.isArray(row?.tokens) ||
            !row.tokens.every(
              (token) =>
                typeof token?.text === "string" &&
                (token.reading == null || typeof token.reading === "string") &&
                (token.lemma == null || typeof token.lemma === "string"),
            ) ||
            row.tokens.map((token) => token.text).join("") !==
              current.get(row.index)
          )
            continue;
          tokens.set(row.index, row.tokens);
          for (const token of row.tokens)
            if (
              token.lemma &&
              token.reportable !== false &&
              token.bucket === "known"
            )
              known.add(token.lemma);
        }
      }
      const cached = sources.get(id);
      if (
        cached?.sidecarHash &&
        cached.sidecarHash === (await episodeSidecarDigest(data))
      ) {
        if (analyzed) {
          cached.known = known;
          cached.lines = cached.lines.map((line) => {
            const row = tokens.get(line.sourceCue!.index);
            return row
              ? indexPassage(line, line.index, line.lang, row, line.translation)
              : line;
          });
        }
        continue;
      }
      sources.set(id, {
        id,
        title: episode.title,
        episode,
        known: analyzed ? known : undefined,
        lines: data.lines.map((line, index) =>
          indexPassage(
            {
              text: line.text,
              startMs: line.startMs,
              endMs: line.endMs,
              sourceCue: {
                index: line.index,
                startMs: line.sourceStartMs,
                endMs: line.sourceStartMs + line.endMs - line.startMs,
              },
            },
            index,
            data.lang,
            tokens.get(line.index),
          ),
        ),
      });
    } catch {
      check();
      incomplete = true;
    }
  }
  check();
  return { sources: [...sources.values()], incomplete, meanings };
}

export async function passageDestination(
  repository: ReadingRepository,
  source: PassageSource,
  line: Passage,
) {
  const doc = source.episode
    ? (await prepareEpisodeReading(repository, source.episode, line)).document
    : await repository.cachedDocument(source.bookId!);
  if (
    !doc ||
    (!source.episode && doc.id !== source.bookId) ||
    readingAccountScope() !== repository.scope ||
    doc.lang !== line.lang
  )
    throw Error("This source is no longer saved.");
  const index = source.episode
    ? doc.sentences.findIndex(
        (s) =>
          s.sourceCue?.index === line.sourceCue?.index &&
          s.sourceCue?.startMs === line.sourceCue?.startMs,
      )
    : line.index;
  const sentence = doc.sentences[index];
  if (
    !sentence ||
    sentence.text !== line.text ||
    (!source.episode && !samePassageTiming(sentence, line)) ||
    sentence.startMs !== line.startMs ||
    sentence.endMs !== line.endMs
  )
    throw Error("This line has changed. Search again.");
  return {
    page: "reading" as const,
    bookId: doc.id,
    encounter: {
      index,
      text: line.text,
      listen: hasAudioTiming(sentence),
      timing: {
        startMs: sentence.startMs,
        endMs: sentence.endMs,
        sourceCue: sentence.sourceCue && { ...sentence.sourceCue },
      },
    },
  };
}
