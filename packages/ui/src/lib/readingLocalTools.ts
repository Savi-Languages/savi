import { api, daemonApi } from "./instances";
import {
  ReadingRepository,
  readingAccountScope,
  withReadingLock,
} from "./readingRepository";
import type { ReadingDocument, ReadingSentence } from "./reading";
import type { WatchReviewItem } from "./watchReview";
export async function readingLocal<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  if (!daemonApi.hasBaseUrl)
    throw Error("Open Savi on your computer to use this local tool.");
  const response = await daemonApi.fetchRaw(
    `${daemonApi.baseUrl}/v2/reading${path}`,
    {
      method,
      headers: {
        authorization: `Bearer ${daemonApi.token ?? ""}`,
        "x-savi-account": api.token ?? "",
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  );
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw Error(
      detail?.error ?? `Local reading tool unavailable (${response.status})`,
    );
  }
  return response.json();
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
): Promise<AlignmentJob> {
  if (audio.size > 64 * 1024 * 1024)
    throw Error(
      "Local alignment supports audio up to 64 MB. Split longer audiobooks into chapters.",
    );
  return readingLocal("/align", "POST", {
    id,
    lang: doc.lang,
    model,
    sentences: doc.sentences.map((s) => s.text),
    audioBase64: base64(new Uint8Array(await audio.arrayBuffer())),
  });
}
export const readingAlignmentStatus = (id: string) =>
  readingLocal<AlignmentJob>(`/align/${id}`);
/** PCM WAV: one channel, 16-bit, 16kHz. The original clip belongs on the answer. */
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
export async function readingClip(
  blob: Blob,
  startMs: number,
  endMs: number,
): Promise<string> {
  if (blob.size > 64 * 1024 * 1024)
    throw Error(
      "This audiobook is too large to decode for Anki on this device. Export a shorter chapter or choose a text-only card.",
    );
  if (!Number.isFinite(startMs)||!Number.isFinite(endMs)||startMs<0||endMs <= startMs || endMs - startMs > 120000)
    throw Error("Choose a clip shorter than two minutes.");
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
interface PendingCard {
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
export class ReadingAnkiQueue {
  private key: string;
  constructor(readonly repository: ReadingRepository) {
    this.key = `account:${repository.scope}:anki-exports`;
  }
  async list(): Promise<PendingCard[]> {
    return (await this.repository.cache.get<PendingCard[]>(this.key)) ?? [];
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
        ]),
        cards = await this.list(),
        old = cards.find((c) => c.key === key);
      if (old) return old;
      if (cards.filter((c) => !c.noteId).length >= 30)
        throw Error("Finish pending Anki exports before adding more cards.");
      const next = {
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
      await this.repository.cache.put(this.key, [...cards, next]);
      return next;
    });
  }
  async send(card: PendingCard): Promise<number> {
    return withReadingLock(this.key, async () => {
      if (card.noteId) return card.noteId;
      if (readingAccountScope() !== this.repository.scope)
        throw Error("Account changed. Reopen this book.");
      try {
        const result = await readingLocal<{ noteId: number }>(
          "/anki",
          "POST",
          card.body,
        );
        if (readingAccountScope() !== this.repository.scope)
          throw Error("Account changed.");
        const latest = await this.list();
        await this.repository.cache.put(
          this.key,
          latest.map((c) =>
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
        return result.noteId;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        const latest = await this.list();
        await this.repository.cache.put(
          this.key,
          latest.map((c) =>
            c.key === card.key ? { ...c, error: message } : c,
          ),
        );
        throw Error(`${message} Your export is saved here for retry.`);
      }
    });
  }
  async retryAll(): Promise<void> {
    const failures: string[] = [];
    for (const c of await this.list())
      if (!c.noteId) {
        try {
          await this.send(c);
        } catch (e) {
          failures.push(String(e));
        }
      }
    if (failures.length)
      throw Error(
        `${failures.length} export(s) still need attention. ${failures[0]}`,
      );
  }
}
