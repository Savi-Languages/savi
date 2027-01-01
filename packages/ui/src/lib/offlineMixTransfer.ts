import { resolvedAudioBlob } from "./audioSource";
import { episodeKey } from "./driveLibrary";
import { episodeSidecarDigest, readingDigest } from "./episodeReading";
import {
  candidates,
  checkMix,
  lengthMs,
  maxClips,
  openMixSource,
  restoreMix,
  type Clip,
  type Copy,
  type SavedMix,
} from "./offlineMix";

export type MixDevice = {
  owner: string;
  lang: string;
  ready: Copy[];
  signal: AbortSignal;
};

function check(device: MixDevice) {
  checkMix(device.owner);
  if (device.signal.aborted) throw Error("Cancelled");
}
function unavailable(): never {
  throw Error("Matching downloads required");
}

// A daemon download and a phone's saved Drive copy have different local
// paths, file IDs and creation times. Match the recording and its exact
// transcript first, then verify the saved audio bytes on both devices.
async function token(copy: Copy, salt: string) {
  const digest = await readingDigest([
    salt,
    episodeKey(copy.ep),
    await episodeSidecarDigest(copy.sidecar),
  ]);
  return digest.slice(0, 32);
}

async function sourceIndex(device: MixDevice, salt: string) {
  const sources = new Map<string, string | null>();
  for (const copy of device.ready) {
    check(device);
    const key = await token(copy, salt);
    sources.set(key, sources.has(key) ? null : copy.source);
  }
  return sources;
}

async function audioDigest(copy: Copy, device: MixDevice) {
  const file = await openMixSource(copy, device.owner, device.signal);
  try {
    const url = new URL(file.url);
    if (
      url.protocol !== "blob:" &&
      !(
        typeof location !== "undefined" &&
        url.host === location.host &&
        url.protocol === location.protocol &&
        url.pathname.startsWith("/_capacitor_file_")
      )
    )
      unavailable();
  } catch {
    file.revoke?.();
    unavailable();
  }
  const audio = await resolvedAudioBlob(file);
  if (!audio.size) unavailable();
  const chunks: number[][] = [];
  const size = 1024 * 1024;
  for (let i = 0; i < audio.size; i += size) {
    check(device);
    const bytes = await audio.slice(i, i + size).arrayBuffer();
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    chunks.push(Array.from(new Uint8Array(hash)));
  }
  check(device);
  return readingDigest(chunks);
}

// A clip may contain a union of intersecting cues. Require whole spoken
// lines without gaps. Never let a remote range address unrelated audio.
function validateClips(used: Clip[], copy: Copy, lang: string) {
  const { all } = candidates([copy], [], lang);
  all.sort((a, b) => a.start - b.start);
  let previous = -1;
  let cursor = 0;
  for (const clip of used.sort((a, b) => a.start - b.start)) {
    if (clip.start < previous) unavailable();
    let edge = clip.start;
    while (cursor < all.length && all[cursor].start < clip.end) {
      const line = all[cursor++];
      if (line.start < clip.start || line.end > clip.end) continue;
      if (line.start > edge) unavailable();
      edge = Math.max(edge, line.end);
    }
    if (edge !== clip.end) unavailable();
    previous = edge;
  }
}

async function proof(device: MixDevice, header: unknown[], clips: Clip[]) {
  const groups = new Map<string, Clip[]>();
  for (const clip of clips) {
    const group = groups.get(clip.source) ?? [];
    group.push(clip);
    groups.set(clip.source, group);
  }
  const hashes = [];
  for (const [source, used] of groups) {
    check(device);
    const matches = device.ready.filter((copy) => copy.source === source);
    if (matches.length !== 1) unavailable();
    validateClips(used, matches[0], device.lang);
    hashes.push(await audioDigest(matches[0], device));
  }
  return readingDigest([device.lang, header, hashes]);
}

// The account stores one scalar per language, including the cursor. A
// single settings write keeps a new queue and its position together.
// Each record uses a salted 16-byte reference, start and duration/flag.
// Even 500 clips fit the 16 KiB setting limit after base64 and JSON.
const stride = 24;
export async function packMix(saved: SavedMix, device: MixDevice) {
  check(device);
  const { mix, position } = saved;
  if (!mix.clips.length || mix.clips.length > maxClips) unavailable();
  const salt = crypto.randomUUID();
  const keys = new Map<string, string>();
  for (const [key, source] of await sourceIndex(device, salt)) {
    if (source) keys.set(source, key);
  }
  const bytes = new Uint8Array(stride * mix.clips.length);
  const data = new DataView(bytes.buffer);
  for (const [i, clip] of mix.clips.entries()) {
    const key = keys.get(clip.source);
    if (!key) unavailable();
    const at = i * stride;
    for (let j = 0; j < 16; j++)
      bytes[at + j] = parseInt(key.slice(2 * j, 2 * j + 2), 16);
    if (clip.start > 0xffffffff) unavailable();
    data.setUint32(at + 16, clip.start);
    data.setUint32(at + 20, lengthMs(clip) * 2 + Number(clip.saved));
  }
  const header = [
    1,
    salt,
    btoa(String.fromCharCode(...bytes)),
    mix.missing,
    mix.request?.minutes ?? null,
    mix.request?.share ?? null,
    position.index,
    position.offset,
  ];
  const digest = await proof(device, header, mix.clips);
  check(device);
  const value = JSON.stringify([...header, digest]);
  if (JSON.stringify(value).length > 16384) unavailable();
  return value;
}

export async function unpackMix(value: unknown, device: MixDevice) {
  check(device);
  if (typeof value !== "string" || value.length > 16384) unavailable();
  const row: unknown = JSON.parse(value);
  if (!Array.isArray(row) || row.length !== 9) unavailable();
  const [schema, salt, encoded, missing, minutes, share, index, offset, hash] =
    row;
  if (
    schema !== 1 ||
    typeof salt !== "string" ||
    salt.length !== 36 ||
    typeof encoded !== "string" ||
    typeof hash !== "string"
  )
    unavailable();
  const bytes = Uint8Array.from(atob(encoded), (ch) => ch.charCodeAt(0));
  if (
    !bytes.length ||
    bytes.length % stride ||
    bytes.length > stride * maxClips
  )
    unavailable();
  const sources = await sourceIndex(device, salt);
  const data = new DataView(bytes.buffer);
  const clips: Clip[] = [];
  let total = 0;
  let saved = 0;
  for (let at = 0; at < bytes.length; at += stride) {
    const key = Array.from(bytes.slice(at, at + 16), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    const source = sources.get(key);
    if (!source) unavailable();
    const start = data.getUint32(at + 16);
    const packed = data.getUint32(at + 20);
    const duration = packed >>> 1;
    const marked = !!(packed & 1);
    clips.push({ source, start, end: start + duration, saved: marked });
    total += duration;
    if (marked) saved += duration;
  }
  const request = minutes === null ? undefined : { minutes, share };
  const restored = restoreMix(
    JSON.stringify({
      mix: { clips, total, saved, missing, request },
      position: { index, offset },
    }),
  );
  if (
    !restored ||
    restored.position.index !== index ||
    restored.position.offset !== offset ||
    (request && !restored.mix.request) ||
    hash !== (await proof(device, row.slice(0, 8), clips))
  )
    unavailable();
  check(device);
  return restored;
}
