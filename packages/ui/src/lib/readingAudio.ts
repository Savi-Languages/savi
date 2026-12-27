import { drive } from "./instances";
import { getAudioSync } from "./audioSyncSettings";
import { ReadingRepository, readingAccountScope } from "./readingRepository";
import type { ReadingRecord } from "./reading";
function checkSync(
  repo: ReadingRepository,
  initial: ReturnType<typeof getAudioSync>,
) {
  if (readingAccountScope() !== repo.scope)
    throw Error("Account changed. Reopen this book.");
  const active = getAudioSync();
  if (
    !active.enabled ||
    active.vaultFolderId !== initial.vaultFolderId ||
    active.vaultPath !== initial.vaultPath
  )
    throw Error("Audio sync changed. Reopen this book.");
}

export async function loadReadingAudio(
  repository: ReadingRepository,
  record: ReadingRecord,
): Promise<Blob | undefined> {
  const setting = getAudioSync();
  if (record.document.source) {
    const { episodeReadingAudioBlob } = await import("./episodeReadingLibrary");
    return episodeReadingAudioBlob(repository, record);
  }
  const local = await repository.audio(record.document.id);
  if (readingAccountScope() !== repository.scope)
    throw Error("Account changed. Reopen this book.");
  if (local) return local;
  if (!record.progress.audioFileId || !setting.enabled) return undefined;
  checkSync(repository, setting);
  const response = await drive.getMedia(record.progress.audioFileId);
  if (!response.ok) throw Error("Could not restore this audiobook from Drive.");
  const blob = await response.blob();
  checkSync(repository, setting);
  if (blob.size > 500 * 1024 * 1024)
    throw Error("Audiobook exceeds this device’s 500 MB import limit.");
  return repository.restoreAudio(record.document.id, blob, () =>
    checkSync(repository, setting),
  );
}
export async function uploadReadingAudio(
  repository: ReadingRepository,
  record: ReadingRecord,
): Promise<string> {
  if (record.document.source)
    throw Error("Episode audio already belongs to your show library.");
  const setting = getAudioSync();
  if (!setting.enabled)
    throw Error(
      "Enable audio sync in Settings before uploading this audiobook.",
    );
  checkSync(repository, setting);
  const revision = await repository.audioRevision(record.document.id);
  const confirm = async (id: string) => {
    if ((await repository.audioRevision(record.document.id)) !== revision)
      throw Error("Audio was replaced. Upload the new recording.");
    checkSync(repository, setting);
    return id;
  };
  const blob = await repository.audio(record.document.id);
  if (!blob) throw Error("Choose the audiobook file on this device first.");
  const bytes = await blob.arrayBuffer();
  const digest = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  checkSync(repository, setting);
  const folder =
    setting.vaultFolderId ?? (await drive.ensureFolderPath(setting.vaultPath));
  checkSync(repository, setting);
  const identity = `reading:${record.document.id}:${digest}`;
  // Reconcile a completed upload whose progress response was lost.
  const existing = (await drive.listSaviFiles()).find(
    (f) =>
      f.appProperties?.saviCaptureId === identity &&
      f.appProperties?.saviType === "reading-audio",
  );
  checkSync(repository, setting);
  if (existing) return confirm(existing.id);
  const result = await drive.resumableCreate(
    bytes,
    blob.type || "application/octet-stream",
    {
      name: `reading-${record.document.id}`,
      parents: [folder],
      appProperties: {
        saviV: "1",
        saviType: "reading-audio",
        saviCaptureId: identity,
        saviEpisodeId: identity,
        saviLang: record.document.lang,
      },
    },
    () => checkSync(repository, setting),
  );
  checkSync(repository, setting);
  return confirm(result.id);
}
