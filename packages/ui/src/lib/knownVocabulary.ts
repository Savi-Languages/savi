import { api } from "./instances";
import { accountSubject } from "./accountSubject";
import { knowledgeRevision } from "./knowledgeChanges";
import type { AnnotatedResponse } from "./types";
type Snapshot = {
  revision: number;
  entries: Record<string, "known" | "word_box">;
};
let cached: { scope: string; snapshot: Snapshot } | null = null;
let pending: { scope: string; task: Promise<void> } | null = null;
const rejected = new Map<string, number>();
let checked: { scope: string; generation: number; at: number } | null = null;
function scope(): string | null {
  try {
    return JSON.stringify([api.baseUrl, accountSubject(api.token)]);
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
/** Conditional scalar check; only a changed vocabulary downloads labels.
 * No timer, transcript text, event history or baseline re-import is involved.
 */
export async function refreshKnownVocabulary(): Promise<void> {
  const owner = scope();
  if (!owner) return;
  const generation = knowledgeRevision();
  if (
    checked?.scope === owner &&
    checked.generation === generation &&
    Date.now() - checked.at < 30_000
  )
    return;
  if (pending?.scope === owner) return pending.task;
  const task = (async () => {
    const old = snapshot(owner);
    const previous = rejectedRevision(owner) ?? old?.revision;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    try {
      const result = await api.getJson<Partial<Snapshot>>(
        "/v2/watch-review/vocabulary" +
          (previous !== undefined ? `?previous=${previous}` : ""),
        controller.signal,
      );
      if (scope() !== owner || knowledgeRevision() !== generation) return;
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
    } catch {
      /*
       * Offline or older backend: keep the last acknowledged account snapshot.
       */
    } finally {
      clearTimeout(timeout);
      if (scope() === owner)
        checked = { scope: owner, generation, at: Date.now() };
    }
  })();
  pending = { scope: owner, task };
  try {
    await task;
  } finally {
    if (pending?.task === task) pending = null;
  }
}
export function searchVocabulary(lang: string) {
  if (!/^ja(-|$)/i.test(lang)) return;
  const owner = scope();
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
