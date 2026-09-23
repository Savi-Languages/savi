import { drive } from "./instances";
import { getAudioSync } from "./audioSyncSettings";
import { ReadingRepository, readingAccountScope } from "./readingRepository";
import type { ReadingRecord } from "./reading";
export async function loadReadingAudio(
  repository: ReadingRepository,
  record: ReadingRecord,
): Promise<Blob | undefined> {
  if (record.document.source) {
    const { episodeReadingAudioBlob } = await import("./episodeReadingLibrary");
    return episodeReadingAudioBlob(repository, record);
  }
  const local = await repository.audio(record.document.id);
  if (local) return local;
  if (!record.progress.audioFileId || !getAudioSync().enabled) return undefined;
  const response = await drive.getMedia(record.progress.audioFileId);
  if (!response.ok) throw Error("Could not restore this audiobook from Drive.");
  const blob = await response.blob();
  if (readingAccountScope() !== repository.scope)
    throw Error("Account changed. Reopen this book.");
  if (blob.size > 500 * 1024 * 1024)
    throw Error("Audiobook exceeds this device’s 500 MB import limit.");
  await repository.setAudio(record.document.id, blob);
  return blob;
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
  const blob = await repository.audio(record.document.id);
  if (!blob) throw Error("Choose the audiobook file on this device first.");
  const bytes = await blob.arrayBuffer();
  const digest = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  if (readingAccountScope() !== repository.scope)
    throw Error("Account changed. Reopen this book.");
  const folder =
    setting.vaultFolderId ?? (await drive.ensureFolderPath(setting.vaultPath));
  if (readingAccountScope() !== repository.scope)
    throw Error("Account changed. Reopen this book.");
  const identity = `reading:${record.document.id}:${digest}`;
  // Reconcile a completed upload whose progress response was lost.
  const existing = (await drive.listSaviFiles()).find(
    (f) =>
      f.appProperties?.saviCaptureId === identity &&
      f.appProperties?.saviType === "reading-audio",
  );
  if (readingAccountScope() !== repository.scope)
    throw Error("Account changed. Reopen this book.");
  if (existing) return existing.id;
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
  );
  if (readingAccountScope() !== repository.scope)
    throw Error("Account changed. Reopen this book.");
  return result.id;
}
