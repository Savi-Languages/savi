// Drive supplies MD5 for binary files. Web Crypto does not expose MD5.
// This is the RFC 1321 checksum used to compare the exact uploaded bytes.
const shifts = [
  [7, 12, 17, 22],
  [5, 9, 14, 20],
  [4, 11, 16, 23],
  [6, 10, 15, 21],
];
const constants = Uint32Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32),
);

export function md5Hex(bytes: Uint8Array): string {
  const state = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
  const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tailStart = bytes.byteLength - (bytes.byteLength % 64);
  for (let offset = 0; offset < tailStart; offset += 64) {
    compress(state, input, offset);
  }

  const rest = bytes.subarray(tailStart);
  const tail = new Uint8Array(rest.length < 56 ? 64 : 128);
  tail.set(rest);
  tail[rest.length] = 0x80;
  const padded = new DataView(tail.buffer);
  padded.setBigUint64(tail.length - 8, BigInt(bytes.byteLength) * 8n, true);
  for (let offset = 0; offset < tail.length; offset += 64) {
    compress(state, padded, offset);
  }

  return Array.from(state, (word) =>
    [0, 8, 16, 24].map((shift) =>
      ((word >>> shift) & 0xff).toString(16).padStart(2, "0"),
    ).join(""),
  ).join("");
}

function compress(state: Uint32Array, block: DataView, offset: number): void {
  let [a, b, c, d] = state;
  for (let i = 0; i < 64; i++) {
    const round = i >>> 4;
    let mix: number;
    let word: number;
    switch (round) {
      case 0:
        mix = (b & c) | (~b & d);
        word = i;
        break;
      case 1:
        mix = (d & b) | (~d & c);
        word = (5 * i + 1) & 15;
        break;
      case 2:
        mix = b ^ c ^ d;
        word = (3 * i + 5) & 15;
        break;
      default:
        mix = c ^ (b | ~d);
        word = (7 * i) & 15;
    }
    const sum = (a + mix + constants[i] + block.getUint32(offset + word * 4, true)) | 0;
    const shift = shifts[round][i & 3];
    a = d;
    d = c;
    c = b;
    b = (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0;
  }
  state[0] += a;
  state[1] += b;
  state[2] += c;
  state[3] += d;
}
