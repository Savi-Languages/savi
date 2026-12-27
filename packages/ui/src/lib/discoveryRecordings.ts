import { guardAccount } from "./accountSubject";
import { api, daemonApi, drive } from "./instances";
import { getAudioSync } from "./audioSyncSettings";
import {
  assembleDriveEpisodes,
  driveLibraryEpisode,
  episodeKey,
  fullIdentity,
  type LibraryEpisode,
} from "./driveLibrary";
import {
  nativeEpisodeDownloads,
  type DownloadCursor,
} from "./episodeDownloads";

export interface DiscoveryChoice {
  key: string;
  title: string;
  show: string;
  created: number;
  open(): Promise<LibraryEpisode>;
}
interface Cursors {
  computer?: string;
  phone?: DownloadCursor | null;
  drive?: string;
}
export interface DiscoveryPage {
  choices: DiscoveryChoice[];
  next?: Cursors;
  warning?: string;
  retry?: Cursors;
}

function choice(episode: LibraryEpisode, check: () => void): DiscoveryChoice {
  return {
    key: episodeKey(episode),
    title: episode.title || episode.id,
    show: episode.show ?? "",
    created: episode.createdAtMs ?? 0,
    open: async () => {
      check();
      return episode;
    },
  };
}

export async function discoveryRecordings(
  limit: number,
  after?: Cursors,
): Promise<DiscoveryPage> {
  const check = guardAccount(api);
  const [computer, phone, remote] = await Promise.allSettled([
    daemonApi.hasBaseUrl && (!after || after.computer !== undefined)
      ? daemonApi.recentRecordings("ja", limit, after?.computer || undefined)
      : Promise.resolve(null),
    !after || after.phone !== undefined
      ? nativeEpisodeDownloads()?.recent?.(
          "ja",
          limit,
          after?.phone ?? undefined,
        )
      : undefined,
    getAudioSync().enabled && (!after || after.drive !== undefined)
      ? drive.recentRecordingAudio("ja", limit, after?.drive || undefined)
      : Promise.resolve(null),
  ]);
  check();
  const choices = new Map<string, DiscoveryChoice>();
  const next: Cursors = {};
  if (computer.status === "fulfilled" && computer.value) {
    for (const ep of computer.value.episodes) {
      const local = choice({ ...ep, source: "daemon" }, check);
      choices.set(local.key, local);
    }
    if (computer.value.next) next.computer = computer.value.next;
  }
  if (phone.status === "fulfilled" && phone.value) {
    for (const ep of phone.value.episodes) {
      const local = choice(driveLibraryEpisode(ep), check);
      if (!choices.has(local.key)) choices.set(local.key, local);
    }
    if (phone.value.next) next.phone = phone.value.next;
  }
  if (remote.status === "fulfilled" && remote.value) {
    for (const file of remote.value.files ?? []) {
      const props = file.appProperties;
      const stamp = props?.saviCaptureId;
      if (!stamp) continue;
      const key = fullIdentity(file).saviCaptureId || stamp;
      if (choices.has(key)) continue;
      choices.set(key, {
        key,
        title: props.saviTitle || props.saviEpisodeId || file.name,
        show: props.saviShow || "",
        created: Date.parse(file.createdTime ?? "") || 0,
        open: async () => {
          check();
          const files = await drive.listCaptureFiles(stamp);
          check();
          const episode = assembleDriveEpisodes(files).find(
            (ep) => ep.audioFileId === file.id || ep.captureId === key,
          );
          if (!episode) throw Error("This recording is still syncing.");
          return driveLibraryEpisode(episode);
        },
      });
    }
    if (remote.value.nextPageToken) next.drive = remote.value.nextPageToken;
  }
  const retry: Cursors = {};
  if (computer.status === "rejected") retry.computer = after?.computer ?? "";
  if (phone.status === "rejected") retry.phone = after?.phone ?? null;
  if (remote.status === "rejected") retry.drive = after?.drive ?? "";
  return {
    choices: [...choices.values()].sort(
      (a, b) => b.created - a.created || a.title.localeCompare(b.title),
    ),
    ...(Object.keys(next).length ? { next } : {}),
    ...(Object.keys(retry).length
      ? { retry, warning: "Some recording sources could not be loaded." }
      : {}),
  };
}
