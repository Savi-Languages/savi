import { computerLibrary, driveCatalog } from "./libraryReads";
import { recordingSources } from "./recordingSources";
import { withRequestTimeout } from "./requestTimeout";
import { ApiError } from "./api";
import { daemonApi, drive } from "./instances";
import { nativeEpisodeDownloads, withSavedEpisodes } from "./episodeDownloads";
import { getAudioSync } from "./audioSyncSettings";
import { driveCopyOf, mergeLibrary, type LibraryEpisode } from "./driveLibrary";
import { buildShowLibrary } from "./showLibrary";
import {
  buildEpisodeReading,
  episodeSidecarDigest,
  episodeRevisionProgress,
  parseEpisodeSubtitles,
  latestEpisodeReadings,
  readingEpisodeKey,
} from "./episodeReading";
import { ReadingRepository, readingAccountScope } from "./readingRepository";
import type { ReadingRecord, ReadingSentence } from "./reading";
import type { Sidecar, SyncManifest } from "./types";
import {
  resolveAudioUrl,
  resolvedAudioBlob,
  resolveSidecar,
  type ResolvedAudio,
} from "./audioSource";

function check(repository: ReadingRepository) {
  if (readingAccountScope() !== repository.scope)
    throw Error("Account changed. Reopen Reading.");
}
const cacheKey = (r: ReadingRepository) => `account:${r.scope}:show-catalog`;
export async function loadCachedReadingCatalog(repository: ReadingRepository) {
  check(repository);
  const episodes =
    (await repository.cache.get<LibraryEpisode[]>(cacheKey(repository))) ?? [];
  check(repository);
  return {
    episodes,
    shows: buildShowLibrary(episodes).shows,
    warnings: [] as string[],
    unavailable: { computer: true, drive: true },
    remote: [] as NonNullable<LibraryEpisode["drive"]>[],
  };
}
export async function loadReadingCatalog(repository: ReadingRepository) {
  check(repository);
  const results = await Promise.allSettled([
    daemonApi.hasBaseUrl
      ? computerLibrary().then((r) => r.episodes)
      : Promise.resolve([]),
    getAudioSync().enabled
      ? driveCatalog()
      : Promise.resolve({ episodes: [], cached: false }),
    nativeEpisodeDownloads()?.list?.() ?? Promise.resolve([]),
  ]);
  check(repository);
  const warnings: string[] = [];
  const cached = (await loadCachedReadingCatalog(repository)).episodes;
  const local =
    results[0].status === "fulfilled"
      ? results[0].value
      : cached.filter((e) => e.source === "daemon");
  const remote =
    results[1].status === "fulfilled"
      ? results[1].value.episodes
      : cached.flatMap((e) => (e.drive ? [e.drive] : []));
  const unavailable = {
    computer: results[0].status === "rejected",
    drive: results[1].status === "rejected" || results[1].value.cached,
  };
  if (unavailable.computer)
    warnings.push("Computer library unavailable. Showing saved entries.");
  if (unavailable.drive)
    warnings.push("Drive library unavailable. Showing saved entries.");
  const saved = results[2].status === "fulfilled" ? results[2].value : [];
  if (results[2].status === "rejected")
    warnings.push("Saved mobile library unavailable. Try again.");
  const available = withSavedEpisodes(remote, saved);
  const episodes: LibraryEpisode[] = mergeLibrary(local, available).map(
    (ep) => ({
      ...ep,
      drive: driveCopyOf(ep, available),
    }),
  );
  check(repository);
  try {
    await repository.cache.put(cacheKey(repository), episodes);
  } catch {
    warnings.push("Could not save the updated catalog for offline use.");
  }
  check(repository);
  return {
    episodes,
    shows: buildShowLibrary(episodes).shows,
    warnings,
    unavailable,
    // Only a live Drive listing can identify the current cloud revision.
    remote: unavailable.drive ? [] : remote,
  };
}
async function daemonResponse<T>(
  ep: LibraryEpisode,
  suffix: string,
  read: (response: Response) => Promise<T>,
) {
  return withRequestTimeout(async (signal) => {
    const response = await daemonApi.fetchRaw(
      `${daemonApi.baseUrl}/v2/episodes/${encodeURIComponent(ep.id)}${suffix}`,
      {
        headers: { authorization: `Bearer ${daemonApi.token ?? ""}` },
        signal,
      },
    );
    if (!response.ok)
      throw Error(
        `Episode ${suffix.includes("subtitles") ? "subtitles" : "metadata"} ` +
          `unavailable (${response.status}).`,
      );
    return read(response);
  });
}
async function audioRevision(ep: LibraryEpisode): Promise<string | null> {
  if (ep.source === "drive") {
    const saved = nativeEpisodeDownloads();
    // A persisted native download owns an immutable, verified revision even
    // after Drive is disconnected. Never substitute current remote metadata.
    if (saved?.verify && (await saved.has(ep))) {
      const revision = ep.drive!.audioRevision;
      if (
        revision &&
        /^[a-f0-9]{32}$/i.test(revision) &&
        (await saved.verify(ep))
      )
        return revision.toLowerCase();
    }
    return (await drive.getMetadata(ep.drive!.audioFileId)).md5Checksum ?? null;
  }
  const m = await daemonResponse<SyncManifest>(
    ep,
    "/sync-manifest",
    (response) => response.json(),
  );
  if (m.capturing) return null;
  return m.files.find((f) => f.kind === "audio")?.md5 ?? null;
}
/** A local entry can outlive its deliverables after a verified Drive upload. */
async function chooseAudioSource(
  ep: LibraryEpisode,
): Promise<{ episode: LibraryEpisode; revision: string | null }> {
  const candidates = [ep];
  if (ep.source === "daemon" && ep.drive && getAudioSync().enabled)
    candidates.push({ ...ep, source: "drive" });
  let firstRevision: string | null = null;
  for (const candidate of candidates) {
    try {
      const revision = await audioRevision(candidate);
      if (candidate === ep) firstRevision = revision;
      if (!revision) continue;
      return { episode: candidate, revision };
    } catch {
      /* A missing local deliverable may still have a verified Drive twin. */
    }
  }
  return { episode: ep, revision: firstRevision };
}
async function subtitleTrack(ep: LibraryEpisode): Promise<string | null> {
  if (ep.source === "daemon") {
    try {
      return await daemonResponse(ep, "/subtitles", (response) =>
        response.text(),
      );
    } catch {
      /* The full track may survive in the matching Drive copy. */
    }
  }
  if (!ep.drive?.subtitlesFileId || !getAudioSync().enabled) return null;
  try {
    const r = await drive.getMedia(ep.drive.subtitlesFileId);
    return r.ok ? await r.text() : null;
  } catch {
    return null;
  }
}

/** Include original subtitle cues that were omitted from the recording. */
export async function episodeStudySubtitles(
  ep: LibraryEpisode,
  sidecar: Sidecar,
  scope: string,
) {
  if (scope) {
    const repository = new ReadingRepository(scope);
    const cached = await repository
      .cachedEpisodeTranscript(
        readingEpisodeKey(ep),
        await episodeSidecarDigest(sidecar),
      )
      .catch(() => undefined);
    check(repository);
    if (cached) {
      // This document matched the exact sidecar digest. Its timed rows already
      // verified the captured spelling when the reading was built.
      const captured = new Map(sidecar.lines.map((line) => [line.index, line]));
      return cached.flatMap((s) => {
        if (!s.sourceCue) return [];
        const line = captured.get(s.sourceCue.index);
        const legacy =
          line &&
          s.startMs === line.startMs &&
          s.endMs === line.endMs &&
          line.sourceStartMs === s.sourceCue.startMs &&
          s.text !== line.text;
        return [
          {
            ...s.sourceCue,
            text: s.text,
            ...(legacy ? { legacyText: line.text } : {}),
          },
        ];
      });
    }
  }
  const raw = await withRequestTimeout(() => subtitleTrack(ep));
  return raw ? parseEpisodeSubtitles(raw) : [];
}
export async function prepareEpisodeReading(
  repository: ReadingRepository,
  ep: LibraryEpisode,
  requiredCue?: ReadingSentence,
  savedSidecar?: Sidecar,
): Promise<ReadingRecord> {
  check(repository);
  const chosen = await chooseAudioSource(ep);
  ep = chosen.episode;
  const before = chosen.revision;
  check(repository);
  let s: Sidecar;
  let fromDownload = false;
  try {
    s = await resolveSidecar(ep);
  } catch (e) {
    check(repository);
    if (!savedSidecar) {
      const previous = latestEpisodeReadings(
        (await repository.list()).books,
      ).find((b) => b.source?.episodeKey === readingEpisodeKey(ep));
      if (previous) return (await repository.open(previous.id)).record;
      throw e;
    }
    s = savedSidecar;
    fromDownload = true;
  }
  // Never associate an offline transcript with a live audio revision.
  const raw = fromDownload ? null : await subtitleTrack(ep);
  const after = fromDownload ? null : await audioRevision(ep).catch(() => null);
  check(repository);
  let document;
  try {
    document = await buildEpisodeReading(
      ep,
      s,
      raw,
      before === after ? before : null,
    );
  } catch (e) {
    if (raw === null) throw e;
    document = await buildEpisodeReading(
      ep,
      s,
      null,
      before === after ? before : null,
    );
  }
  if (
    raw !== null &&
    requiredCue &&
    !document.sentences.some(
      (s) =>
        s.sourceCue?.index === requiredCue.sourceCue?.index &&
        s.sourceCue?.startMs === requiredCue.sourceCue?.startMs &&
        s.startMs === requiredCue.startMs &&
        s.endMs === requiredCue.endMs &&
        s.text === requiredCue.text,
    )
  ) {
    // The full subtitle track can differ from the line that was recorded.
    document = await buildEpisodeReading(
      ep,
      s,
      null,
      before === after ? before : null,
    );
  }
  // Preserve an existing snapshot and its progress on repeat open.
  const books = (await repository.list()).books;
  const existing = books.find((b) => b.id === document.id);
  if (existing) {
    const opened = await repository.open(existing.id);
    return opened.record;
  }
  const old = latestEpisodeReadings(books).find(
    (b) => b.source?.episodeKey === document.source!.episodeKey,
  );
  if (
    !document.source!.audioMd5 &&
    old?.source?.audioMd5 &&
    old.source.transcriptHash === document.source!.transcriptHash &&
    old.source.sidecarHash === document.source!.sidecarHash
  ) {
    // A transient metadata outage must not replace a known snapshot with a
    // permanently unverifiable audio link. Playback still rechecks the source.
    return (await repository.open(old.id)).record;
  }
  let progress;
  if (old) {
    try {
      const { record } = await repository.open(old.id);
      progress = episodeRevisionProgress(record, document);
    } catch (e) {
      // A different device can delete the old copy after the library refresh.
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    }
  }
  check(repository);
  return (await repository.add(document, undefined, progress)).record;
}
/** Find the same capture, verify the exact timeline/audio revision, then
 *  resolve.
 * Never trust a stored path or Drive id alone. Failure leaves text available.
 */
export async function resolveEpisodeReadingAudio(
  repository: ReadingRepository,
  record: ReadingRecord,
): Promise<ResolvedAudio> {
  const source = record.document.source!;
  check(repository);
  const cached = await repository.audio(record.document.id);
  check(repository);
  if (cached) {
    const url = URL.createObjectURL(cached);
    return { url, revoke: () => URL.revokeObjectURL(url) };
  }
  if (!source.audioMd5) throw Error("This edition has no verified recording.");
  let unavailable: Error | undefined;
  for await (const ep of recordingSources(
    source.episodeId,
    source.captureId,
    record.document.lang,
  )) {
    try {
      check(repository);
      if ((await audioRevision(ep)) !== source.audioMd5)
        throw Error(
          "Original audio changed or could not be verified. Reopen this " +
            "episode from your shows to refresh it.",
        );
      const sidecar = await resolveSidecar(ep);
      check(repository);
      if ((await episodeSidecarDigest(sidecar)) !== source.sidecarHash)
        throw Error(
          "Episode timing changed. Reopen this episode from your shows to " +
            "refresh it.",
        );
      const audio = await resolveAudioUrl(ep);
      try {
        check(repository);
        if ((await audioRevision(ep)) !== source.audioMd5)
          throw Error("Episode audio changed while opening. Try again.");
        check(repository);
        return audio;
      } catch (error) {
        audio.revoke?.();
        throw error;
      }
    } catch (error) {
      check(repository);
      if (error instanceof Error) unavailable = error;
    }
  }
  throw (
    unavailable ??
    Error(
      "Original audio is unavailable on this device. Your text is still saved.",
    )
  );
}
export async function episodeReadingAudioBlob(
  repository: ReadingRepository,
  record: ReadingRecord,
): Promise<Blob> {
  const source = await resolveEpisodeReadingAudio(repository, record);
  const blob = await resolvedAudioBlob(source);
  check(repository);
  return blob;
}

/**
 * An explicit download, stored under the immutable transcript/audio revision.
 */
export async function cacheEpisodeReadingAudio(
  repository: ReadingRepository,
  record: ReadingRecord,
): Promise<void> {
  const blob = await episodeReadingAudioBlob(repository, record);
  if (blob.size > 500 * 1024 * 1024)
    throw Error("Episode audio exceeds the 500 MB offline limit.");
  // Revalidate after download so an in-place update cannot enter the offline
  // cache.
  const verified = await resolveEpisodeReadingAudio(repository, record);
  verified.revoke?.();
  check(repository);
  await repository.setAudio(record.document.id, blob);
}
