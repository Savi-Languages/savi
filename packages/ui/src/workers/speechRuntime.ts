import { env } from "@huggingface/transformers";

// The locked Transformers.js 3.8.1 distribution ships this exact ONNX binary.
// Model files already use transformers-cache. The decoder does not.
const file = "ort-wasm-simd-threaded.jsep.wasm";
const sha256 =
  "c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39";

async function verified(response?: Response) {
  if (!response?.ok) return;
  const bytes = await response.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0"));
  if (hex.join("") === sha256) return bytes;
}

async function runtimeCache() {
  try {
    return await self.caches.open("transformers-cache");
  } catch {
    // The normal online path can work in a private window without storage.
    return undefined;
  }
}

// One dedicated worker owns one transcription, including its network policy.
export async function prepareSpeechRuntime(offline: boolean) {
  env.allowLocalModels = offline;
  env.allowRemoteModels = !offline;
  if (offline) {
    // On a cache miss Transformers tries /models even with the Hub disabled.
    // Return the same miss for optional files without making an HTTP request.
    self.fetch = async () => new Response(null, { status: 404 });
  }
  const cache = await runtimeCache();
  const wasm = env.backends.onnx.wasm;
  if (!cache || !wasm) {
    if (offline) throw Error("Offline transcription files missing");
    return;
  }
  const prefix =
    "https://cdn.jsdelivr.net/npm/@huggingface/transformers@" +
    env.version +
    "/dist/";
  const url = prefix + file;
  let bytes = await cache
    .match(url)
    .then(verified)
    .catch(() => undefined);
  if (!bytes) {
    if (offline) throw Error("Offline transcription files missing");
    bytes = await verified(await self.fetch(url));
    if (!bytes) throw Error("Transcription runtime failed to download");
    try {
      await cache.put(url, new Response(bytes));
    } catch {
      // Use the verified bytes for this run even if the cache is full.
    }
  }
  wasm.wasmBinary = bytes;
  if (offline) {
    // Use the loader embedded in onnxruntime-web. A CDN prefix would
    // separately trigger import() even when the WASM bytes were provided.
    wasm.wasmPaths = {};
    wasm.numThreads = 1;
  }
}
