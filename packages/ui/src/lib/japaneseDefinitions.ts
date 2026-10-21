import manifest from "../assets/japanese-definitions/manifest.json";
import { reviewHighlightTarget } from "./reviewTargetHighlight";

export interface JapaneseDefinition { word: string; pos: string; glosses: string[] }
type Shard = Record<string, JapaneseDefinition[]>;
const assets = import.meta.glob<string>("../assets/japanese-definitions/*.bin", { query: "?url", import: "default", eager: true });
const cache = new Map<string, Promise<Shard>>();
export const japaneseDefinitionSource = { name: "日本語 Wiktionary", license: manifest.license, licenseUrl: manifest.licenseUrl };
export const japaneseDefinitionUrl = (word: string) => `https://ja.wiktionary.org/wiki/${encodeURIComponent(word)}`;
export function japaneseDefinitionTerm(target: string): string {
  return reviewHighlightTarget(target).normalize("NFC");
}
function shardName(term: string) {
  let hash = 0;
  for (const character of term) hash = (hash * 31 + character.codePointAt(0)!) % 64;
  return `${String(hash).padStart(2, "0")}.bin`;
}
async function loadShard(name: string): Promise<Shard> {
  const metadata = manifest.shards[name as keyof typeof manifest.shards];
  const response = await fetch(assets[`../assets/japanese-definitions/${name}`], { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error("Dictionary unavailable");
  const compressed = await response.arrayBuffer();
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", compressed)), byte => byte.toString(16).padStart(2, "0")).join("");
  if (compressed.byteLength !== metadata.bytes || hash !== metadata.sha256) throw Error("Dictionary integrity check failed");
  const expanded = await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  if (expanded.byteLength !== metadata.uncompressedBytes) throw Error("Dictionary size check failed");
  const data = JSON.parse(new TextDecoder().decode(expanded));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("Dictionary format is invalid");
  return data;
}
/** Bundled public dictionary only: no review text, account token, or network
 * dictionary query leaves the app. A failed shard can be retried. */
export async function lookupJapaneseDefinition(target: string): Promise<JapaneseDefinition[]> {
  const term = japaneseDefinitionTerm(target);
  if (!term || term.length > 128) return [];
  const name = shardName(term);
  let request = cache.get(name);
  if (!request) {
    request = loadShard(name).catch(error => { if (cache.get(name) === request) cache.delete(name); throw error; });
    cache.set(name, request);
    if (cache.size > 8) cache.delete(cache.keys().next().value!);
  }
  const shard = await request;
  const entries = Object.prototype.hasOwnProperty.call(shard, term) ? shard[term] : [];
  if (!Array.isArray(entries) || entries.some(entry => typeof entry?.word !== "string" || typeof entry.pos !== "string" ||
      !Array.isArray(entry.glosses) || entry.glosses.some(gloss => typeof gloss !== "string"))) throw Error("Dictionary entry is invalid");
  return entries;
}
