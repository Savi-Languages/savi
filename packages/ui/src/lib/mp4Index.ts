// Reading a fragmented MP4's structure well enough to fetch three seconds of
// it instead of all of it.
//
// A CMAF file written by the daemon looks like:
//
//   ftyp | moov            <- the init segment (~709 bytes), needed once
//   moof | mdat            <- fragment 0, independently decodable
//   moof | mdat            <- fragment 1
//   ...                    <- ~95 of them for a 3-minute episode
//   mfra                   <- the random-access index, at the END
//   ...mfro                <- last 4 bytes: how big mfra is
//
// So a client that wants one line fetches the head (init), the tail (index),
// and the byte range of the two fragments covering that line — about 67 KB
// against 3 MB. Everything here is PURE: bytes in, numbers out, no network and
// no MediaSource, because that is the part worth testing exhaustively.

/** One random-access point: a fragment's start time and where it begins. */
export interface FragmentEntry {
  /** Decode time in the track's own timescale (NOT milliseconds). */
  timeTicks: number;
  /** Absolute byte offset of the `moof` box in the file. */
  moofOffset: number;
}

export interface FragmentIndex {
  entries: FragmentEntry[];
  /** Ticks per second for `timeTicks` — 44100 for our AAC. */
  timescale: number;
}

interface Box {
  type: string;
  /** Offset of the box's payload (after the 8-byte header). */
  start: number;
  /** Offset one past the end of the whole box. */
  end: number;
}

/** Walk the boxes directly inside `[from, to)`. Stops on a malformed size
 *  rather than looping — these bytes come off the network. */
function* boxes(b: Uint8Array, from = 0, to = b.byteLength): Generator<Box> {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let off = from;
  while (off + 8 <= to) {
    const size = view.getUint32(off);
    const type = String.fromCharCode(
      b[off + 4],
      b[off + 5],
      b[off + 6],
      b[off + 7],
    );
    if (size < 8) return;
    yield { type, start: off + 8, end: Math.min(off + size, to) };
    off += size;
  }
}

function findBox(
  b: Uint8Array,
  path: string[],
  from = 0,
  to = b.byteLength,
): Box | null {
  const [head, ...rest] = path;
  for (const box of boxes(b, from, to)) {
    if (box.type !== head) continue;
    return rest.length === 0 ? box : findBox(b, rest, box.start, box.end);
  }
  return null;
}

/**
 * Length of the init segment — everything before the first `moof`, or before
 * the `sidx` index that 0.76.6+ files carry ahead of it (`ftyp | moov | sidx |
 * moof …`). The index is not init data, and finding it is enough: the first
 * `moof` may lie past the bytes read so far.
 *
 * Returns `null` when no fragment is present, which is how a caller learns the
 * file is a plain MP4 and this whole path does not apply.
 */
export function initSegmentEnd(head: Uint8Array): number | null {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  let off = 0;
  while (off + 8 <= head.byteLength) {
    const size = view.getUint32(off);
    const type = String.fromCharCode(
      head[off + 4],
      head[off + 5],
      head[off + 6],
      head[off + 7],
    );
    if (type === "moof" || type === "sidx") return off;
    if (size < 8) return null;
    off += size;
  }
  return null; // need more bytes, or not fragmented
}

/**
 * The total duration a 0.76.6+ file's up-front `sidx` declares, in its own
 * timescale, or `null` when there is no `sidx` before the first `moof` (an
 * older file) or `head` cuts it off.
 */
export function sidxDuration(
  head: Uint8Array,
): { ticks: number; timescale: number } | null {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  for (const box of boxes(head)) {
    if (box.type === "moof") return null;
    if (box.type !== "sidx") continue;
    const at = box.start;
    if (box.end !== at - 8 + view.getUint32(at - 8)) return null; // truncated
    const version = head[at];
    const timescale = view.getUint32(at + 8);
    // v0: 32-bit earliest_presentation_time + first_offset; v1: 64-bit.
    const countAt = at + 12 + (version === 1 ? 16 : 8) + 2;
    if (countAt + 2 > box.end || timescale === 0) return null;
    const count = view.getUint16(countAt);
    if (countAt + 2 + 12 * count > box.end) return null;
    let ticks = 0;
    for (let i = 0; i < count; i++)
      ticks += view.getUint32(countAt + 2 + 12 * i + 4);
    return { ticks, timescale };
  }
  return null;
}

/**
 * The track's timescale, from `moov/trak/mdia/mdhd`.
 *
 * Required because `tfra` times are in TICKS, not milliseconds — treating
 * 88064 as a millisecond count would put every clip 20 times too far into the
 * episode, and plausibly enough that it would look like a sync bug rather than
 * a units bug.
 */
export function mediaTimescale(init: Uint8Array): number | null {
  const mdhd = findBox(init, ["moov", "trak", "mdia", "mdhd"]);
  if (!mdhd) return null;
  const view = new DataView(init.buffer, init.byteOffset, init.byteLength);
  const version = init[mdhd.start];
  // v0: creation+modification are 32-bit; v1: 64-bit. Timescale follows both.
  const at = mdhd.start + 4 + (version === 1 ? 16 : 8);
  if (at + 4 > mdhd.end) return null;
  const ts = view.getUint32(at);
  return ts > 0 ? ts : null;
}

/**
 * Size of the trailing `mfra`, read from the `mfro` box in the last 4 bytes.
 */
export function mfraSizeFromTail(tail: Uint8Array): number | null {
  if (tail.byteLength < 4) return null;
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  const size = view.getUint32(tail.byteLength - 4);
  return size >= 16 ? size : null;
}

/**
 * Parse the random-access index out of a file's tail.
 *
 * `tail` must contain the whole `mfra`; `tailStart` is its absolute offset in
 * the file so entry offsets stay absolute.
 */
export function parseMfra(
  tail: Uint8Array,
  tailStart: number,
  timescale: number,
): FragmentIndex | null {
  const size = mfraSizeFromTail(tail);
  if (size === null) return null;
  const fileEnd = tailStart + tail.byteLength;
  const mfraAt = fileEnd - size - tailStart;
  if (mfraAt < 0 || mfraAt + 8 > tail.byteLength) return null;

  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  const type = String.fromCharCode(
    tail[mfraAt + 4],
    tail[mfraAt + 5],
    tail[mfraAt + 6],
    tail[mfraAt + 7],
  );
  if (type !== "mfra") return null;

  const tfra = findBox(tail, ["tfra"], mfraAt + 8, mfraAt + size);
  if (!tfra) return null;

  const version = tail[tfra.start];
  // sizes packs how many bytes the trailing traf/trun/sample numbers use.
  const sizes = view.getUint32(tfra.start + 8);
  const lengthOfTraf = ((sizes >> 4) & 3) + 1;
  const lengthOfTrun = ((sizes >> 2) & 3) + 1;
  const lengthOfSample = (sizes & 3) + 1;
  const count = view.getUint32(tfra.start + 12);

  const entries: FragmentEntry[] = [];
  let at = tfra.start + 16;
  for (let i = 0; i < count; i++) {
    let timeTicks: number;
    let moofOffset: number;
    if (version === 1) {
      // 64-bit. Reading as two 32-bit halves keeps this working without
      // BigInt; the high word is 0 for any file a person will ever have (it
      // would take ~150 years of audio at 44.1 kHz to overflow).
      if (at + 16 > tfra.end) break;
      timeTicks = view.getUint32(at) * 2 ** 32 + view.getUint32(at + 4);
      moofOffset = view.getUint32(at + 8) * 2 ** 32 + view.getUint32(at + 12);
      at += 16;
    } else {
      if (at + 8 > tfra.end) break;
      timeTicks = view.getUint32(at);
      moofOffset = view.getUint32(at + 4);
      at += 8;
    }
    at += lengthOfTraf + lengthOfTrun + lengthOfSample;
    entries.push({ timeTicks, moofOffset });
  }
  return entries.length ? { entries, timescale } : null;
}

/** The byte range covering `[startMs, endMs)`, or null if it can't be placed.
 *
 *  Whole fragments, because a fragment is the smallest independently decodable
 *  unit — half of one decodes to nothing. The range therefore starts at or
 *  BEFORE `startMs`, which is exactly what playback wants: the decoder needs
 *  the samples leading up to the first one you hear. */
export function clipByteRange(
  index: FragmentIndex,
  fileSize: number,
  startMs: number,
  endMs: number,
): { start: number; end: number; fragmentStartMs: number } | null {
  const { entries, timescale } = index;
  if (!entries.length || endMs <= startMs) return null;
  const toMs = (ticks: number) => (ticks / timescale) * 1000;

  // Last fragment starting at or before startMs.
  let first = 0;
  for (let i = 0; i < entries.length; i++) {
    if (toMs(entries[i].timeTicks) <= startMs) first = i;
    else break;
  }
  // First fragment starting at or after endMs bounds the far side; its offset
  // is where our range stops. Falling off the end means "to end of file".
  let endOffset = fileSize;
  for (let i = first; i < entries.length; i++) {
    if (toMs(entries[i].timeTicks) >= endMs) {
      endOffset = entries[i].moofOffset;
      break;
    }
  }
  const start = entries[first].moofOffset;
  if (endOffset <= start) return null;
  return {
    start,
    end: endOffset,
    fragmentStartMs: toMs(entries[first].timeTicks),
  };
}
