import { api } from "./instances";
import { accountSubject } from "./accountSubject";
import { knowledgeRevision } from "./knowledgeChanges";
import { withRequestTimeout } from "./requestTimeout";
import type { AnnotatedResponse } from "./types";
type Snapshot = {
  revision: number;
  entries: Record<string, "known" | "word_box">;
};
let cached: { scope: string; snapshot: Snapshot } | null = null;
const pending = new Map<string, { generation: number; task: Promise<void> }>();
const rejected = new Map<string, number>();
let checked: { scope: string; generation: number; at: number } | null = null;
function scope(lang = "ja"): string | null {
  try {
    if (!/^[a-z]{2,3}$/.test(lang)) return null;
    const key = [api.baseUrl, accountSubject(api.token)];
    // Preserve the existing Japanese watch-review cache on upgrade.
    if (lang !== "ja") key.push(lang);
    return JSON.stringify(key);
  } catch {
    return null;
  }
}
function rejectedRevision(owner: string): number | undefined {
  if (rejected.has(owner)) return rejected.get(owner);
  try {
    const raw = localStorage.getItem("savi.vocabulary-rejected:" + owner);
    if (raw !== null) {
      const n = Number(raw);
      if (Number.isSafeInteger(n) && n >= 0) {
        rejected.set(owner, n);
        return n;
      }
    }
  } catch {
    /* Memory fallback. */
  }
}
function valid(value: unknown): value is Snapshot {
  if (!value || typeof value !== "object") return false;
  const v = value as Snapshot;
  return (
    Number.isSafeInteger(v.revision) &&
    v.revision >= 0 &&
    !!v.entries &&
    typeof v.entries === "object" &&
    !Array.isArray(v.entries) &&
    Object.keys(v.entries).length <= 20_000 &&
    Object.entries(v.entries).every(
      ([k, b]) => k.length <= 512 && (b === "known" || b === "word_box"),
    )
  );
}
function snapshot(owner: string): Snapshot | undefined {
  if (cached?.scope === owner) return cached.snapshot;
  cached = null;
  try {
    const raw = localStorage.getItem("savi.vocabulary:" + owner);
    if (raw && raw.length <= 2_000_000) {
      const value = JSON.parse(raw);
      if (valid(value)) {
        cached = { scope: owner, snapshot: value };
        return value;
      }
    }
  } catch {
    /* Private browsing/quota: retain the in-memory projection. */
  }
}
// The watch-review endpoint only projects Japanese. Other languages use
// the signed-in learner's buckets, never the companion's shared ratings.
async function languageBuckets(lang: string, generation: number) {
  const { buckets } = await withRequestTimeout(
    () => api.wordsBuckets(lang),
    3000,
  );
  if (!buckets || typeof buckets !== "object" || Array.isArray(buckets))
    throw Error("Missing vocabulary buckets");
  const entries = Object.fromEntries(
    Object.entries(buckets).filter(([, value]) => value !== "new"),
  );
  // Bucket responses have no server revision. The local generation is
  // never sent to the Japanese conditional endpoint.
  const value = { entries, revision: generation };
  if (!valid(value)) throw Error("Invalid vocabulary buckets");
  return value;
}
export async function refreshKnownVocabulary(language = "ja"): Promise<void> {
  const lang = language.toLowerCase().split("-")[0];
  const owner = scope(lang);
  if (!owner) return;
  const generation = knowledgeRevision();
  if (
    checked?.scope === owner &&
    checked.generation === generation &&
    Date.now() - checked.at < 30_000
  )
    return;
  const running = pending.get(owner);
  if (running?.generation === generation) return running.task;
  const task = (async () => {
    const old = snapshot(owner);
    const previous = rejectedRevision(owner) ?? old?.revision;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    try {
      const result =
        lang === "ja"
          ? await api.getJson<Partial<Snapshot>>(
              "/v2/watch-review/vocabulary" +
                (previous !== undefined ? `?previous=${previous}` : ""),
              controller.signal,
            )
          : await languageBuckets(lang, generation);
      if (scope(lang) !== owner || knowledgeRevision() !== generation) return;
      if (result.entries !== undefined) {
        if (!valid(result)) {
          if (Number.isSafeInteger(result.revision) && result.revision! >= 0) {
            rejected.set(owner, result.revision!);
            try {
              localStorage.setItem(
                "savi.vocabulary-rejected:" + owner,
                String(result.revision),
              );
            } catch {
              /* Memory fallback. */
            }
          }
          throw Error("Invalid vocabulary projection");
        }
        cached = { scope: owner, snapshot: result };
        rejected.delete(owner);
        try {
          localStorage.removeItem("savi.vocabulary-rejected:" + owner);
        } catch {
          /* Memory fallback. */
        }
        try {
          localStorage.setItem(
            "savi.vocabulary:" + owner,
            JSON.stringify(result),
          );
        } catch {
          /* Memory cache remains usable. */
        }
      } else if (!old || result.revision !== old.revision) {
        throw Error("Missing vocabulary projection");
      }
      checked = { scope: owner, generation, at: Date.now() };
    } catch {
      /*
       * Offline or older backend: keep the last acknowledged account snapshot.
       */
    } finally {
      clearTimeout(timeout);
    }
  })();
  pending.set(owner, { generation, task });
  try {
    await task;
  } finally {
    if (pending.get(owner)?.task === task) pending.delete(owner);
  }
}
export function searchVocabulary(lang: string) {
  const owner = scope(lang.toLowerCase().split("-")[0]);
  return owner ? snapshot(owner)?.entries : undefined;
}

const originals = new WeakMap<AnnotatedResponse, AnnotatedResponse>();
/**
 * Apply canonical lemmas, never substrings, stems, or components of
 * expressions.
 */
export function applyKnownVocabulary(
  annotated: AnnotatedResponse,
): AnnotatedResponse {
  annotated = originals.get(annotated) ?? annotated;
  if (annotated.lang !== "ja") return annotated;
  const owner = scope();
  const saved = owner ? snapshot(owner) : undefined;
  if (!saved) return annotated;
  const result = {
    ...annotated,
    lines: annotated.lines.map((line) => ({
      ...line,
      tokens: line.tokens.map((token) => {
        const bucket =
          token.lemma &&
          token.reportable !== false &&
          Object.prototype.hasOwnProperty.call(saved.entries, token.lemma)
            ? saved.entries[token.lemma]
            : undefined;
        return bucket
          ? {
              ...token,
              bucket,
              status:
                bucket === "known" ? ("known" as const) : ("studied" as const),
            }
          : token;
      }),
    })),
  };
  originals.set(result, annotated);
  return result;
}
