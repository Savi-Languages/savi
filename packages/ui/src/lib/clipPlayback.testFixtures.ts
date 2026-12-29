import type { RangeFetcher } from "./clipPlayback";
import {
  REAL_FILE_SIZE,
  REAL_INIT,
  REAL_MFRA,
  REAL_MFRA_OFFSET,
} from "./__fixtures__/realFragmentedMp4";

/**
 * A stand-in for the real episode: its actual init segment at the front, its
 * actual mfra index at the back, zeros for the audio in between. Every offset
 * the parser follows is therefore a real one, so this exercises the range
 * PLANNING end to end without a network or a 3 MB fixture.
 */
function fakeFile(): Uint8Array {
  const f = new Uint8Array(REAL_FILE_SIZE);
  f.set(REAL_INIT, 0);
  // A moof immediately after the init segment, where the index says one is.
  f.set([0, 0, 0, 8, 0x6d, 0x6f, 0x6f, 0x66], REAL_INIT.byteLength);
  f.set(REAL_MFRA, REAL_MFRA_OFFSET);
  return f;
}

function fetcherOver(
  file: Uint8Array,
): RangeFetcher & { calls: Array<[number, number]> } {
  const calls: Array<[number, number]> = [];
  const fn = (async (start: number, end: number) => {
    calls.push([start, end]);
    return { bytes: file.subarray(start, end + 1), totalSize: file.byteLength };
  }) as RangeFetcher & { calls: Array<[number, number]> };
  fn.calls = calls;
  return fn;
}

export { fetcherOver, fakeFile };
