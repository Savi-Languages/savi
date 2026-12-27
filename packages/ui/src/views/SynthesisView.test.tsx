// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api";
import type { LibraryEpisode } from "../lib/driveLibrary";
import { studyEpisode } from "../lib/episodeStudy";
import { resolveSidecar } from "../lib/audioSource";
import { api } from "../lib/instances";
import { existingRecap } from "../lib/recapSource";
import SynthesisView from "./SynthesisView";

vi.mock("../lib/episodeStudy", async (original) => ({
  ...(await original<typeof import("../lib/episodeStudy")>()),
  studyEpisode: vi.fn(),
}));
vi.mock("../lib/recapSource", () => ({ existingRecap: vi.fn() }));

vi.mock("../lib/audioSource", () => ({ resolveSidecar: vi.fn() }));

const episode: LibraryEpisode = {
  id: "ep1",
  title: "Rain",
  source: "drive",
  lang: "ja",
  lineCount: 7,
  durationMs: 93000,
  takeCount: 1,
};

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("keeps a saved recap playable and retries vocabulary", async () => {
  vi.mocked(existingRecap).mockResolvedValue({ url: "saved.m4a" });
  vi.mocked(studyEpisode)
    .mockRejectedValueOnce(
      new ApiError(503, "Temporarily unavailable", "/v2/study/episode"),
    )
    .mockResolvedValueOnce({
      annotated: { lang: "ja", lines: [] },
      synthesis: {
        episodeId: episode.id,
        lang: "ja",
        knownTokens: 3,
        reportableTokens: 4,
        new: [],
        wordBox: [],
      },
    });
  const { container } = render(
    <SynthesisView episode={episode} onBack={() => {}} />,
  );
  expect(
    await screen.findByText("Vocabulary analysis could not be loaded."),
  ).toBeTruthy();
  expect(screen.getByText("1:33 · 7 subtitle lines")).toBeTruthy();
  expect(container.querySelector("audio")?.getAttribute("src")).toBe(
    "saved.m4a",
  );
  expect(screen.queryByRole("button", { name: "Rebuild" })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Retry vocabulary analysis" }),
  );
  expect(await screen.findByText("75%")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Rebuild" })).toBeTruthy();
  expect(screen.queryByText(/unavailable on this server/)).toBeNull();
});

it("distinguishes a missing transcript from a missing service", async () => {
  vi.mocked(existingRecap).mockResolvedValue(null);
  vi.mocked(studyEpisode).mockRejectedValue(
    new ApiError(404, "File missing", "/drive/files/transcript"),
  );
  render(<SynthesisView episode={episode} onBack={() => {}} />);
  expect(
    await screen.findByText("Vocabulary analysis could not be loaded."),
  ).toBeTruthy();
  expect(screen.queryByText(/unavailable on this server/)).toBeNull();
});

it("keeps the recap and builds a transcript report offline", async () => {
  vi.mocked(existingRecap).mockResolvedValue({ url: "saved.m4a" });
  vi.mocked(studyEpisode).mockRejectedValue(
    new ApiError(404, "Missing", "/v2/study/episode"),
  );
  vi.mocked(resolveSidecar).mockResolvedValue({
    title: "Rain",
    source: "",
    lang: "ja",
    spans: [],
    lines: [
      { index: 0, text: "猫と犬", startMs: 0, endMs: 4000, sourceStartMs: 0 },
      { index: 5, text: "猫", startMs: 3000, endMs: 5000, sourceStartMs: 3000 },
    ],
  });
  const data = {
    new: [],
    wordBox: [
      {
        lemma: "猫",
        exposures: 3,
        exposureDays: 2,
        lastSeenMs: 0,
        graduationCandidate: false,
      },
    ],
  };
  let finish!: (value: typeof data) => void;
  const words = vi.spyOn(api, "wordsReport").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  try {
    const { container } = render(
      <SynthesisView episode={episode} onBack={() => {}} />,
    );
    expect(await screen.findByText("0:05")).toBeTruthy();
    expect(resolveSidecar).toHaveBeenCalledOnce();
    expect(screen.queryByText("From your word box")).toBeNull();
    await act(async () => finish(data));
    expect(
      await screen.findByRole("heading", { name: "From your word box" }),
    ).toBeTruthy();
    expect(screen.getByText("猫と犬")).toBeTruthy();
    expect(screen.getByText("0:05")).toBeTruthy();
    expect(screen.queryByText(/Retry vocabulary analysis|You knew/)).toBeNull();
    expect(container.querySelector("audio")?.getAttribute("src")).toBe(
      "saved.m4a",
    );
  } finally {
    words.mockRestore();
  }
});

it(
  "keeps local subtitle totals on " + "screen while retrying a cloud outage",
  async () => {
    vi.mocked(existingRecap).mockResolvedValue(null);
    vi.mocked(resolveSidecar).mockResolvedValue({
      title: "Rain",
      source: "",
      lang: "ja",
      spans: [],
      lines: [
        {
          index: 0,
          text: "猫です。",
          startMs: 0,
          endMs: 3000,
          sourceStartMs: 0,
        },
      ],
    });
    const words = vi
      .spyOn(api, "wordsReport")
      .mockRejectedValue(Error("Offline"));
    let finish!: (value: Awaited<ReturnType<typeof studyEpisode>>) => void;
    vi.mocked(studyEpisode)
      .mockRejectedValueOnce(
        new ApiError(503, "Unavailable", "/v2/study/episode"),
      )
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            finish = done;
          }),
      );
    try {
      render(<SynthesisView episode={episode} onBack={() => {}} />);
      expect(await screen.findByText("0:03")).toBeTruthy();
      expect(
        screen.queryByText("Vocabulary analysis could not be loaded."),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Retry vocabulary " + "analysis" }),
      );
      expect(await screen.findByText("Retrying vocabulary…")).toBeTruthy();
      expect(screen.getByText("0:03")).toBeTruthy();
      await act(async () =>
        finish({
          annotated: { lang: "ja", lines: [] },
          synthesis: {
            episodeId: episode.id,
            lang: "ja",
            knownTokens: 1,
            reportableTokens: 1,
            new: [],
            wordBox: [],
          },
        }),
      );
      expect(await screen.findByText("100%")).toBeTruthy();
      expect(screen.queryByText("Retrying vocabulary…")).toBeNull();
    } finally {
      words.mockRestore();
    }
  },
);

it.each([401, 403])(
  "drops old word-box evidence after a retry loses access (%i)",
  async (status) => {
    vi.mocked(existingRecap).mockResolvedValue(null);
    vi.mocked(resolveSidecar).mockResolvedValue({
      title: "Rain",
      source: "",
      lang: "ja",
      spans: [],
      lines: [
        { index: 0, text: "猫", startMs: 0, endMs: 4000, sourceStartMs: 0 },
      ],
    });
    const temporary = new ApiError(503, "Unavailable", "/v2/study/episode");
    vi.mocked(studyEpisode)
      .mockRejectedValueOnce(temporary)
      .mockRejectedValueOnce(temporary)
      .mockRejectedValueOnce(
        new ApiError(status, "Access", "/v2/study/episode"),
      );
    let finish!: (value: Awaited<ReturnType<typeof api.wordsReport>>) => void;
    const words = vi
      .spyOn(api, "wordsReport")
      .mockResolvedValueOnce({ new: [], wordBox: [] })
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            finish = done;
          }),
      );
    try {
      render(<SynthesisView episode={episode} onBack={() => {}} />);
      expect(await screen.findByText("0:04")).toBeTruthy();
      const retry = () =>
        screen.getByRole("button", { name: "Retry " + "vocabulary analysis" });
      fireEvent.click(retry());
      await screen.findByRole("button", { name: "Retry vocabulary analysis" });
      fireEvent.click(retry());
      expect(
        await screen.findByText(
          "Vocabulary analysis could not be " + "loaded.",
        ),
      ).toBeTruthy();
      await act(async () => finish({ new: [], wordBox: [] }));
      expect(
        screen.queryByRole("region", { name: "Transcript study report" }),
      ).toBeNull();
      expect(words).toHaveBeenCalledTimes(2);
    } finally {
      words.mockRestore();
    }
  },
);

it(
  "reads the local daemon transcript when " +
    "its analysis service is unavailable",
  async () => {
    vi.mocked(existingRecap).mockResolvedValue(null);
    vi.mocked(studyEpisode).mockRejectedValue(
      new ApiError(503, "Unavailable", "/synthesis"),
    );
    vi.mocked(resolveSidecar).mockResolvedValue({
      title: "Rain",
      source: "",
      lang: "ja",
      spans: [],
      lines: [
        {
          index: 0,
          text: "雨です。",
          startMs: 0,
          endMs: 3000,
          sourceStartMs: 0,
        },
      ],
    });
    const words = vi
      .spyOn(api, "wordsReport")
      .mockResolvedValue({ new: [], wordBox: [] });
    try {
      render(
        <SynthesisView
          episode={{ ...episode, source: "daemon" }}
          onBack={() => {}}
        />,
      );
      expect(await screen.findByText("0:03")).toBeTruthy();
      expect(resolveSidecar).toHaveBeenCalledTimes(1);
    } finally {
      words.mockRestore();
    }
  },
);
