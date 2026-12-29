// @vitest-environment jsdom
import { act, renderHook, waitFor, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const study = vi.hoisted(() => vi.fn());
const coverage = vi.hoisted(() => vi.fn());
vi.mock("./episodeStudy", () => ({
  studyEpisode: study,
  refreshEpisodeCoverage: coverage,
  studyAccountScope: () => "account",
}));
vi.mock("./instances", () => ({
  api: { baseUrl: "test", token: "test" },
  daemonApi: { baseUrl: "local", token: "local" },
}));
import { useEpisodeStudy } from "./useEpisodeStudy";
import { notifyKnowledgeChanged } from "./knowledgeChanges";
const episode = { source: "drive", id: "test", lang: "ja" } as any;
const sidecar = { lang: "ja", lines: [{ index: 1, text: "食べない" }] } as any;
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  study.mockReset();
  coverage.mockReset();
});
it(
  "library object refreshes do not reanalyze, content and knowledge " +
    "changes do",
  async () => {
    study.mockResolvedValue({ annotated: { lang: "ja", lines: [] } });
    coverage.mockImplementation(async (a) => a);
    const { rerender } = renderHook(
      ({ ep, sc }) => useEpisodeStudy(ep, sc, true, 0),
      { initialProps: { ep: episode, sc: sidecar } },
    );
    await waitFor(() => expect(study).toHaveBeenCalledTimes(1));
    for (let n = 0; n < 100; n++)
      rerender({
        ep: { ...episode, title: String(n) },
        sc: { ...sidecar, lines: [...sidecar.lines] },
      });
    expect(study).toHaveBeenCalledTimes(1);
    act(() => notifyKnowledgeChanged());
    await waitFor(() => expect(coverage).toHaveBeenCalledTimes(1));
    rerender({
      ep: episode,
      sc: { ...sidecar, lines: [{ index: 1, text: "食べた" }] },
    });
    await waitFor(() => expect(study).toHaveBeenCalledTimes(2));
  },
);
it(
  "does no timed refreshes during an " +
    "hour idle and coalesces focus wakeups",
  async () => {
    vi.useFakeTimers();
    study.mockResolvedValue({ annotated: { lang: "ja", lines: [] } });
    coverage.mockImplementation(async (a) => a);
    renderHook(() => useEpisodeStudy(episode, sidecar, true, 0));
    await act(async () => {});
    for (let n = 0; n < 100; n++)
      act(() => window.dispatchEvent(new Event("focus")));
    await act(async () => {});
    expect(study).toHaveBeenCalledTimes(1);
    for (let n = 0; n < 60; n++)
      await act(async () => {
        vi.advanceTimersByTime(60000);
      });
    expect(study).toHaveBeenCalledTimes(1);
    expect(coverage).toHaveBeenCalledTimes(1);
  },
);
it("rejects wrong-language labels even for matching cues", async () => {
  const lines = [{ index: 1, tokens: [{ text: "食べない", lemma: "食べる" }] }];
  study.mockResolvedValueOnce({ annotated: { lang: "es", lines } });
  const { result, rerender } = renderHook(
    (retry) => useEpisodeStudy(episode, sidecar, true, retry),
    { initialProps: 0 },
  );
  await act(async () => {});
  expect(result.current.annotated.size).toBe(0);
  expect(result.current.studyError).toBeTruthy();
  study.mockResolvedValueOnce({ annotated: { lang: "ja-JP", lines } });
  rerender(1);
  await waitFor(() => expect(result.current.annotated.size).toBe(1));
  expect(result.current.studyError).toBeNull();
});
it("an older request cannot overwrite a knowledge correction", async () => {
  let finish!: (x: unknown) => void;
  study.mockImplementationOnce(
    () =>
      new Promise((r) => {
        finish = r;
      }),
  );
  const { result } = renderHook(() =>
    useEpisodeStudy(episode, sidecar, true, 0),
  );
  study.mockResolvedValue({
    annotated: { lines: [{ index: 1, tokens: [{ text: "known" }] }] },
  });
  act(() => notifyKnowledgeChanged());
  await waitFor(() =>
    expect(result.current.annotated.get(1)?.[0].text).toBe("known"),
  );
  await act(async () =>
    finish({
      annotated: { lines: [{ index: 1, tokens: [{ text: "stale" }] }] },
    }),
  );
  expect(result.current.annotated.get(1)?.[0].text).toBe("known");
});

it(
  "does no analysis or coverage work while minimized, including knowledge " +
    "events",
  async () => {
    vi.useFakeTimers();
    study.mockResolvedValue({ annotated: { lang: "ja", lines: [] } });
    coverage.mockImplementation(async (a) => a);
    const { rerender } = renderHook(
      ({ active }) => useEpisodeStudy(episode, sidecar, true, 0, active),
      { initialProps: { active: false } },
    );
    await act(async () => {
      vi.advanceTimersByTime(120000);
      notifyKnowledgeChanged();
    });
    expect(study).not.toHaveBeenCalled();
    expect(coverage).not.toHaveBeenCalled();
    rerender({ active: true });
    await act(async () => {});
    expect(study).toHaveBeenCalledTimes(1);
    rerender({ active: false });
    await act(async () => {
      vi.advanceTimersByTime(120000);
    });
    expect(coverage).not.toHaveBeenCalled();
  },
);

it(
  "slow or failed initial analysis " + "cannot create a timer retry storm",
  async () => {
    vi.useFakeTimers();
    let fail!: (x: unknown) => void;
    study.mockImplementation(() => new Promise((_, r) => (fail = r)));
    renderHook(() => useEpisodeStudy(episode, sidecar, true, 0));
    await act(async () => {});
    await act(async () => {
      vi.advanceTimersByTime(180000);
    });
    expect(study).toHaveBeenCalledTimes(1);
    await act(async () => fail(Error("offline")));
    await act(async () => {
      vi.advanceTimersByTime(180000);
    });
    expect(study).toHaveBeenCalledTimes(1);
  },
);
it("does not poll while the document is hidden", async () => {
  vi.useFakeTimers();
  study.mockResolvedValue({ annotated: { lang: "ja", lines: [] } });
  coverage.mockImplementation(async (a) => a);
  renderHook(() => useEpisodeStudy(episode, sidecar, true, 0));
  await act(async () => {});
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await act(async () => {
    vi.advanceTimersByTime(120000);
  });
  expect(coverage).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(coverage).toHaveBeenCalledTimes(1);
  hidden.mockRestore();
});

it(
  "a failed explicit correction cannot be replayed by automatic timer " +
    "ticks or minimize/restore",
  async () => {
    vi.useFakeTimers();
    study.mockResolvedValue({ annotated: { lang: "ja", lines: [] } });
    coverage.mockRejectedValue(Error("legacy full fallback failed"));
    const { rerender } = renderHook(
      ({ active, retry }) =>
        useEpisodeStudy(episode, sidecar, true, retry, active),
      { initialProps: { active: true, retry: 0 } },
    );
    await act(async () => {});
    await act(async () => notifyKnowledgeChanged());
    expect(coverage).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 60; i++)
      await act(async () => {
        vi.advanceTimersByTime(60000);
      });
    rerender({ active: false, retry: 0 });
    rerender({ active: true, retry: 0 });
    await act(async () => {});
    expect(coverage).toHaveBeenCalledTimes(1);
    rerender({ active: true, retry: 1 });
    await act(async () => {});
    expect(coverage).toHaveBeenCalledTimes(2);
  },
);

it(
  "retains initial analysis across minimize and restore without restarting " +
    "it",
  async () => {
    let finish!: (x: unknown) => void;
    study.mockImplementation(() => new Promise((r) => (finish = r)));
    coverage.mockImplementation(async (a) => a);
    const { rerender, result } = renderHook(
      ({ active }) => useEpisodeStudy(episode, sidecar, true, 0, active),
      { initialProps: { active: true } },
    );
    rerender({ active: false });
    rerender({ active: true });
    expect(study).toHaveBeenCalledTimes(1);
    rerender({ active: false });
    await act(async () =>
      finish({
        annotated: {
          lang: "ja",
          lines: [{ index: 1, tokens: [{ text: "retained" }] }],
        },
      }),
    );
    rerender({ active: true });
    await act(async () => {});
    expect(study).toHaveBeenCalledTimes(1);
    expect(result.current.annotated.get(1)?.[0].text).toBe("retained");
  },
);

it(
  "re-enabling word tools starts fresh work after cancelling an in-flight " +
    "result",
  async () => {
    let finish!: (x: unknown) => void;
    study.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    const { rerender, result } = renderHook(
      ({ enabled }) => useEpisodeStudy(episode, sidecar, enabled, 0),
      { initialProps: { enabled: true } },
    );
    rerender({ enabled: false });
    study.mockResolvedValue({
      annotated: {
        lang: "ja",
        lines: [{ index: 1, tokens: [{ text: "fresh" }] }],
      },
    });
    rerender({ enabled: true });
    await act(async () => {});
    expect(study).toHaveBeenCalledTimes(2);
    await act(async () => finish({ annotated: { lang: "ja", lines: [] } }));
    expect(result.current.annotated.get(1)?.[0].text).toBe("fresh");
  },
);

it(
  "recovers a transient automatic overlay failure after a five-minute " +
    "backoff",
  async () => {
    vi.useFakeTimers();
    study.mockResolvedValue({ annotated: { lang: "ja", lines: [] } });
    coverage
      .mockRejectedValueOnce(Error("offline"))
      .mockImplementation(async (a) => a);
    renderHook(() => useEpisodeStudy(episode, sidecar, true, 0));
    await act(async () => {});
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(coverage).toHaveBeenCalledTimes(1);
    for (let n = 0; n < 4; n++)
      await act(async () => {
        vi.advanceTimersByTime(60000);
        window.dispatchEvent(new Event("focus"));
      });
    expect(coverage).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(60000);
      window.dispatchEvent(new Event("focus"));
    });
    expect(coverage).toHaveBeenCalledTimes(2);
    expect(study).toHaveBeenCalledTimes(1);
  },
);
