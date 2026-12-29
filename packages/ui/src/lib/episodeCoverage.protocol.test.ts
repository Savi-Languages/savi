import { beforeEach, expect, it, vi } from "vitest";
const post = vi.hoisted(() => vi.fn());
vi.mock("./instances", () => ({
  api: { baseUrl: "cloud", token: null, postJson: post },
  daemonApi: { baseUrl: "local" },
}));
vi.mock("./audioSource", () => ({ resolveSidecar: vi.fn() }));
import { refreshEpisodeCoverage, studyEpisode } from "./episodeStudy";
import { ApiError } from "./api";
import { resolveSidecar } from "./audioSource";
import { api } from "./instances";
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
it.each([
  ["es", "ja", "ja"],
  ["und", "ja", "ja"],
  ["ja", "und", "ja"],
  ["ja", "", "ja"],
])(
  "matches analysis and coverage for episode %s and track %s",
  async (lang, track, expected) => {
    const selected = { ...episode, lang };
    const transcript = { ...sidecar, lang: track };
    post.mockResolvedValueOnce({ annotated: initial() }).mockResolvedValueOnce({
      revision: "r",
      labels: [{ bucket: "known", status: "known" }],
    });
    const { annotated } = await studyEpisode(selected, transcript);
    await refreshEpisodeCoverage(annotated, selected, transcript);
    expect(post.mock.calls.map(([route, body]) => [route, body.lang])).toEqual([
      ["/v2/study/episode", expected],
      ["/v2/study/coverage", expected],
    ]);
  },
);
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

it.each(["lemma", "text"])("uses UTF-8 byte limits on %s", async (field) => {
  const annotation = initial();
  const token = annotation.lines[0].tokens[0];
  token[field] = "猫".repeat(333) + "x";
  post.mockResolvedValueOnce({
    revision: "at-limit",
    labels: [{ bucket: null }],
  });
  await refreshEpisodeCoverage(annotation, episode, sidecar);
  expect(post).toHaveBeenCalledTimes(1);
  const large = initial();
  large.lines[0].tokens[0][field] = token[field] + "x";
  post.mockReset().mockResolvedValue({
    annotated: annotation,
    revision: "over-limit",
    labels: [{ bucket: null }],
  });
  const retained = await refreshEpisodeCoverage(large, episode, sidecar);
  expect(retained).toBe(large);
  expect(post).not.toHaveBeenCalled();
  expect(await refreshEpisodeCoverage(large, episode, sidecar, true)).toBe(
    annotation,
  );
  expect(post.mock.calls.map((c) => c[0])).toEqual(["/v2/study/episode"]);
});

it("does not post a previous account's delayed sidecar", async () => {
  const user = api as unknown as { token: string | null };
  user.token = "dev:A";
  try {
    post.mockResolvedValue({ annotated: initial() });
    vi.mocked(resolveSidecar).mockResolvedValueOnce(sidecar as any);
    const result = studyEpisode(episode as any);
    user.token = "dev:B";
    await expect(result).rejects.toThrow(/account/i);
    expect(post).not.toHaveBeenCalled();
  } finally {
    user.token = null;
  }
});

it.each([404, 501])("stops a %i fallback across accounts", async (status) => {
  const user = api as unknown as { token: string | null };
  user.token = "dev:A" + status;
  try {
    post.mockResolvedValue({ annotated: initial() });
    post.mockRejectedValueOnce(new ApiError(status, "missing"));
    const result = refreshEpisodeCoverage(initial(), episode, sidecar, true);
    user.token = "dev:B";
    await expect(result).rejects.toThrow(/scope|account/i);
    expect(post.mock.calls.map((c) => c[0])).toEqual(["/v2/study/coverage"]);
  } finally {
    user.token = null;
  }
});
