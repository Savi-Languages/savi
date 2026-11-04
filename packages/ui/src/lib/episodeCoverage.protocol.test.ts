import { beforeEach, expect, it, vi } from "vitest";
const post = vi.hoisted(() => vi.fn());
vi.mock("./instances", () => ({
  api: { baseUrl: "cloud", token: null, postJson: post },
  daemonApi: { baseUrl: "local" },
}));
vi.mock("./audioSource", () => ({ resolveSidecar: vi.fn() }));
import { refreshEpisodeCoverage } from "./episodeStudy";
const episode = { source: "drive", id: "ep", lang: "ja" } as const;
const sidecar = { lang: "ja", lines: [] };
const initial = () =>
  ({
    lang: "ja",
    lines: [
      {
        index: 1,
        tokens: [{ text: "食べない", lemma: "食べる", reportable: true }],
      },
    ],
  }) as any;
beforeEach(() => post.mockReset());
it(
  "sends terms once and only a " + "compact key on unchanged refreshes",
  async () => {
    post.mockResolvedValueOnce({
      revision: "r",
      termsKey: "k",
      labels: [{ bucket: null, status: "no_evidence" }],
    });
    const a = await refreshEpisodeCoverage(initial(), episode, sidecar);
    expect(post.mock.calls[0][1].terms).toHaveLength(1);
    post.mockResolvedValueOnce({ revision: "r", termsKey: "k" });
    expect(await refreshEpisodeCoverage(a, episode, sidecar)).toBe(a);
    expect(post.mock.calls[1][1]).toEqual({
      lang: "ja",
      termsKey: "k",
      previous: "r",
      fresh: false,
    });
  },
);
it(
  "resends terms once after instance replacement and rejects repeated " +
    "cache misses",
  async () => {
    post.mockResolvedValueOnce({
      revision: "r",
      termsKey: "k",
      labels: [{ bucket: null, status: "no_evidence" }],
    });
    const a = await refreshEpisodeCoverage(initial(), episode, sidecar);
    post
      .mockResolvedValueOnce({ termsRequired: true, termsKey: "k" })
      .mockResolvedValueOnce({ revision: "r", termsKey: "k" });
    expect(await refreshEpisodeCoverage(a, episode, sidecar)).toBe(a);
    expect(post.mock.calls[2][1].terms).toHaveLength(1);
    post.mockResolvedValue({ termsRequired: true, termsKey: "k" });
    await expect(refreshEpisodeCoverage(a, episode, sidecar)).rejects.toThrow(
      "Invalid coverage response",
    );
    expect(post).toHaveBeenCalledTimes(5);
  },
);
it(
  "older coverage implementations still receive full terms when they " +
    "return no key",
  async () => {
    post
      .mockResolvedValueOnce({ revision: "r", labels: [{ bucket: null }] })
      .mockResolvedValueOnce({ revision: "r" });
    const a = await refreshEpisodeCoverage(initial(), episode, sidecar);
    await refreshEpisodeCoverage(a, episode, sidecar);
    expect(post.mock.calls[1][1].terms).toHaveLength(1);
  },
);

it(
  "explicit corrections force server " + "revalidation across instances",
  async () => {
    post.mockResolvedValueOnce({
      revision: "r",
      labels: [{ bucket: "known", status: "known" }],
    });
    await refreshEpisodeCoverage(initial(), episode, sidecar, true);
    expect(post.mock.calls[0][1].fresh).toBe(true);
  },
);
