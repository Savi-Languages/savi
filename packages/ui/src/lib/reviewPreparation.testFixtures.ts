import { beforeEach, vi } from "vitest";
import type { LibraryEpisode } from "./driveLibrary";
import type { Sidecar } from "./types";

const mocks = vi.hoisted(() => ({ settings: vi.fn(), request: vi.fn() }));
vi.mock("./instances", () => ({
  api: {
    baseUrl: "https://test.invalid",
    token: "e30.eyJpc3MiOiJ0ZXN0Iiwic3ViIjoidXNlciJ9.test",
    getSettings: mocks.settings,
  },
}));
vi.mock("./watchReview", () => ({ watchReviewRequest: mocks.request }));
const resolve = vi.hoisted(() => vi.fn());
vi.mock("./audioSource", () => ({ resolveSidecar: resolve }));
const episode = {
  id: "netflix:1",
  captureId: "netflix_1",
  lang: "ja",
  title: "Episode",
} as LibraryEpisode;
const sidecar = {
  lines: [
    {
      index: 0,
      text: "食べました",
      startMs: 100,
      endMs: 900,
      sourceStartMs: 5000,
    },
  ],
} as Sidecar;
beforeEach(() => {
  vi.clearAllMocks();
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, String(v)),
    removeItem: (k: string) => values.delete(k),
    key: (i: number) => [...values.keys()][i] ?? null,
    get length() {
      return values.size;
    },
  });
  mocks.request.mockImplementation(
    async (path: string, _method: string, body: Record<string, unknown>) =>
      path === "/prepare"
        ? { analysisIds: ["id"], status: "staged", contentVersioning: 1 }
        : {
            sourceId: body.sourceId,
            analysisIds: body.analysisIds,
            revision: 1,
          },
  );
});

export { mocks, episode, sidecar, resolve };
