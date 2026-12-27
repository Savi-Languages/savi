import { api, daemonApi } from "./instances";
import {
  ReadingRepository,
  readingAccountScope,
  withReadingLock,
} from "./readingRepository";
import type { ReadingDocument, ReadingSentence } from "./reading";
import type { WatchReviewItem } from "./watchReview";
class ReadingLocalError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export async function readingLocal<T>(
  path: string,
  method = "GET",
  body?: unknown,
  scope?: string,
  signal?: AbortSignal,
): Promise<T> {
  const verify = () => {
    signal?.throwIfAborted();
    if (scope !== undefined && readingAccountScope() !== scope)
      throw Error("Account changed. Reopen the reading library.");
  };
  verify();
  if (!daemonApi.hasBaseUrl)
    throw Error("Open Savi on your computer to use this local tool.");
  const response = await daemonApi.fetchRaw(
    `${daemonApi.baseUrl}/v2/reading${path}`,
    {
      method,
      signal,
      headers: {
        authorization: `Bearer ${daemonApi.token ?? ""}`,
        "x-savi-account": api.token ?? "",
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  );
  verify();
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    verify();
    throw new ReadingLocalError(
      detail?.error ?? `Local reading tool unavailable (${response.status})`,
      response.status,
    );
  }
  const result = await response.json();
  verify();
  return result;
}
export const readingTools = () =>
  readingLocal<{ alignment: boolean; anki: boolean }>("/tools");
function base64(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(binary);
}
export interface AlignmentJob {
  state: "running" | "done" | "failed";
  message: string;
  progress?: number;
  result?: { sentences: ReadingSentence[]; aligned: number; total: number };
}
export async function startReadingAlignment(
  id: string,
  doc: ReadingDocument,
  audio: File,
  model: string,
  signal?: AbortSignal,
  scope = readingAccountScope(),
): Promise<AlignmentJob> {
  signal?.throwIfAborted();
  if (audio.size > 64 * 1024 * 1024)
    throw Error(
      "Local alignment supports audio up to 64 MB. Split longer audiobooks " +
        "into chapters.",
    );
  const bytes = await audio.arrayBuffer();
  signal?.throwIfAborted();
  return readingLocal(
    "/align",
    "POST",
    {
      id,
      lang: doc.lang,
      model,
      sentences: doc.sentences.map((s) => s.text),
      audioBase64: base64(new Uint8Array(bytes)),
    },
    scope,
    signal,
  );
}
export const readingAlignmentStatus = (
  id: string,
  signal?: AbortSignal,
  scope = readingAccountScope(),
) =>
  readingLocal<AlignmentJob>(`/align/${id}`, "GET", undefined, scope, signal);
/** A saved ID may precede a rejected/lost start request. The daemon's POST is
 * idempotent for that ID; only a confirmed missing job permits another upload.
 */
export async function resumeReadingAlignment(
  id: string,
  doc: ReadingDocument,
  audio: File,
  model: string,
  signal?: AbortSignal,
  scope = readingAccountScope(),
): Promise<AlignmentJob> {
  signal?.throwIfAborted();
  try {
    return await readingAlignmentStatus(id, signal, scope);
  } catch (error) {
    if (!(error instanceof ReadingLocalError) || error.status !== 404)
      throw error;
    signal?.throwIfAborted();
    return startReadingAlignment(id, doc, audio, model, signal, scope);
  }
}
/**
 * PCM WAV: one channel, 16-bit, 16kHz. The original clip belongs on the answer.
 */
export function encodeReadingWav(
  samples: Float32Array,
  rate = 16000,
): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2),
    view = new DataView(bytes.buffer);
  const ascii = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++)
      view.setUint8(offset + i, s.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++)
    view.setInt16(
      44 + i * 2,
      Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767),
      true,
    );
  return bytes;
}
type NativeStudyClip = (
  source: string,
  startMs: number,
  endMs: number,
) => Promise<string>;
let nativeStudyClip: NativeStudyClip | undefined;
export function configureReadingClip(host: NativeStudyClip) {
  nativeStudyClip = host;
}
export async function readingAnkiAudio(
  source: string | undefined,
  load: () => Promise<Blob | undefined>,
  startMs: number,
  endMs: number,
) {
  if (nativeStudyClip) {
    checkClipRange(startMs, endMs);
    if (!source) throw Error("Wait for the original recording to load.");
    return nativeStudyClip(source, startMs, endMs);
  }
  const blob = await load();
  if (!blob) throw Error("Choose this audiobook on the current device first.");
  return readingClip(blob, startMs, endMs);
}
function checkClipRange(startMs: number, endMs: number) {
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    startMs < 0 ||
    endMs <= startMs ||
    endMs - startMs > 120000
  )
    throw Error("Choose a clip shorter than two minutes.");
}
export async function readingClip(
  blob: Blob,
  startMs: number,
  endMs: number,
): Promise<string> {
  checkClipRange(startMs, endMs);
  if (blob.size > 64 * 1024 * 1024)
    throw Error(
      "This audiobook is too large to decode for Anki on this device. " +
        "Export a shorter chapter or choose a text-only card.",
    );
  if (typeof OfflineAudioContext === "undefined")
    throw Error(
      "This browser cannot extract audio for Anki. Turn off original " +
        "audio to export a text-only card.",
    );
  const decoder = new OfflineAudioContext(1, 1, 16000),
    decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
  if (endMs > decoded.duration * 1000 + 100)
    throw Error(
      "The audio ends before this passage. Choose the matching audiobook.",
    );
  if (decoded.sampleRate !== 16000 || startMs >= decoded.duration * 1000)
    throw Error("Cannot extract this passage from the selected audio.");
  const start = Math.floor((startMs / 1000) * 16000),
    end = Math.min(decoded.length, Math.ceil((endMs / 1000) * 16000)),
    samples = new Float32Array(end - start);
  for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
    const data = decoded.getChannelData(ch);
    for (let i = start; i < end; i++)
      samples[i - start] += data[i] / decoded.numberOfChannels;
  }
  return base64(encodeReadingWav(samples));
}
export interface PendingCard {
  key: string;
  term: string;
  body: {
    episodeId: string;
    lineText: string;
    term: string;
    reading?: string;
    deck: string;
    cardType: "word" | "sentence";
    audioBase64?: string;
  };
  noteId?: number;
  error?: string;
}
const queueListeners = new Set<() => void>();
export function subscribeReadingExports(listener: () => void) {
  queueListeners.add(listener);
  return () => {
    queueListeners.delete(listener);
  };
}
export class ReadingAnkiQueue {
  private key: string;
  constructor(readonly repository: ReadingRepository) {
    this.key = `account:${repository.scope}:anki-exports`;
  }
  private checkAccount() {
    if (readingAccountScope() !== this.repository.scope)
      throw Error("Account changed. Reopen this book.");
  }
  async list(): Promise<PendingCard[]> {
    this.checkAccount();
    const cards =
      (await this.repository.cache.get<PendingCard[]>(this.key)) ?? [];
    this.checkAccount();
    return cards;
  }
  private async save(cards: PendingCard[]) {
    this.checkAccount();
    await this.repository.cache.put(this.key, cards);
    this.checkAccount();
    for (const listener of queueListeners) {
      try {
        listener();
      } catch {
        /* A view notification cannot undo a stored export. */
      }
    }
  }
  async prepare(
    item: WatchReviewItem,
    deck: string,
    cardType: "word" | "sentence",
    clip?: string,
    reading?: string,
  ): Promise<PendingCard> {
    return withReadingLock(this.key, async () => {
      const key = JSON.stringify([
        item.episodeId,
        item.lineText,
        item.focus,
        cardType,
        deck.trim(),
      ]);
      const cards = await this.list(),
        old = cards.find((c) => c.key === key);
      if (old?.noteId) return old;
      if (old) {
        const updated = {
          ...old,
          error: undefined,
          body: { ...old.body, audioBase64: clip, reading },
        };
        await this.save(
          cards.map((card) => (card.key === key ? updated : card)),
        );
        return updated;
      }
      if (cards.filter((c) => !c.noteId).length >= 30)
        throw Error("Finish pending Anki exports before adding more cards.");
      const next: PendingCard = {
        key,
        term: item.focus,
        body: {
          episodeId: item.episodeId,
          lineText: item.lineText,
          term: item.focus,
          deck: deck.trim(),
          cardType,
          audioBase64: clip,
          reading,
        },
      };
      await this.save([...cards, next]);
      return next;
    });
  }
  async remove(key: string): Promise<PendingCard | undefined> {
    return withReadingLock(this.key, async () => {
      const cards = await this.list(),
        card = cards.find((c) => c.key === key);
      if (card?.noteId)
        throw Error("This card is already exported. Manage it in Anki.");
      if (card) await this.save(cards.filter((c) => c.key !== key));
      return card;
    });
  }
  async restore(card: PendingCard) {
    return withReadingLock(this.key, async () => {
      const cards = await this.list();
      if (cards.some((c) => c.key === card.key)) return;
      if (cards.filter((c) => !c.noteId).length >= 30)
        throw Error("Finish pending Anki exports before restoring this card.");
      await this.save([...cards, card]);
    });
  }
  async send(requested: PendingCard) {
    return withReadingLock(this.key, async () => {
      // Another view may have removed or sent the same card while this request
      // waited.
      const card = (await this.list()).find((c) => c.key === requested.key);
      if (!card) throw Error("This export was removed from the queue.");
      if (card.noteId) return { noteId: card.noteId, alreadyExported: true };
      try {
        const result = await readingLocal<{
          noteId: number;
          alreadyExported?: boolean;
        }>("/anki", "POST", card.body);
        this.checkAccount();
        await this.save(
          (await this.list()).map((c) =>
            c.key === card.key
              ? {
                  ...c,
                  body: { ...c.body, audioBase64: undefined },
                  noteId: result.noteId,
                  error: undefined,
                }
              : c,
          ),
        );
        return result;
      } catch (error) {
        this.checkAccount();
        const message = error instanceof Error ? error.message : String(error);
        await this.save(
          (await this.list()).map((c) =>
            c.key === card.key ? { ...c, error: message } : c,
          ),
        );
        throw Error(`${message} Your export is saved here for retry.`);
      }
    });
  }
  async retryAll(): Promise<void> {
    const failures: string[] = [];
    for (const card of await this.list())
      if (!card.noteId) {
        try {
          await this.send(card);
        } catch (error) {
          failures.push(error instanceof Error ? error.message : String(error));
        }
      }
    if (failures.length)
      throw Error(
        `${failures.length} export(s) still need attention. ${failures[0]}`,
      );
  }
}
