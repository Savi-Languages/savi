import { afterEach } from "vitest";
import { resetTranscriptSync } from "./transcriptSyncSettings";
import { ApiError } from "./api";
import { ReadingRepository, type ReadingCache } from "./readingRepository";
import {
  emptyReadingProgress,
  readingSummary,
  type ReadingDocument,
  type ReadingRecord,
} from "./reading";

afterEach(resetTranscriptSync);
type Request = NonNullable<ConstructorParameters<typeof ReadingRepository>[2]>;
class Cache implements ReadingCache {
  values = new Map<string, unknown>();
  fail = false;
  async get<T>(key: string) {
    return this.values.get(key) as T | undefined;
  }
  async put<T>(key: string, value: T) {
    if (this.fail) throw Error("disk full");
    this.values.set(key, structuredClone(value));
  }
  async delete(key: string) {
    this.values.delete(key);
  }
  async all<T>(prefix: string) {
    return [...this.values]
      .filter(([k]) => k.startsWith(prefix))
      .map(([, v]) => v as T);
  }
}
const doc: ReadingDocument = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Test",
  author: "",
  lang: "ja",
  sentences: [{ text: "猫。" }, { text: "犬。" }],
};
function server() {
  let remote: ReadingRecord | undefined;
  let offline = false;
  const calls: string[] = [];
  return {
    set offline(v: boolean) {
      offline = v;
    },
    get remote() {
      return remote;
    },
    calls,
    request: async <T>(
      path: string,
      method: string,
      body: unknown,
    ): Promise<T> => {
      calls.push(method + path);
      if (offline) throw new ApiError(0, "offline");
      if (method === "GET" && !path)
        return { books: remote ? [readingSummary(remote)] : [] } as T;
      if (method === "POST")
        remote ??= {
          document: body as ReadingDocument,
          progress: emptyReadingProgress(),
          version: 1,
          updatedAtMs: 1,
        };
      if (method === "PUT") {
        const b = body as {
          expectedVersion: number;
          progress: ReadingRecord["progress"];
        };
        if (b.expectedVersion !== remote?.version)
          throw new ApiError(409, "conflict");
        remote = {
          ...remote!,
          progress: b.progress,
          version: remote!.version + 1,
        };
      }
      return structuredClone(remote) as T;
    },
  };
}

export { Cache, doc, server, type Request };
