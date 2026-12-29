// @vitest-environment jsdom
import {
  installPlayerFixture,
  playerMocks,
  episode,
  flush,
  mount,
  play,
} from "./playerTestFixture";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import PlayerView from "../PlayerView";
import { beforeEach, describe, expect, it, vi } from "vitest";

installPlayerFixture();

it("uses the Coast reader for queued reading and listening", async () => {
  playerMocks.state.lineCount = 3;
  const { container, media } = await mount();
  act(() => media.metadata());
  const audio = container.querySelector("audio");
  const reader = container.querySelector(".reading-reader");
  expect(reader).toBeTruthy();
  expect(reader?.querySelector(".reading-paper .reading-cue")).toBeTruthy();
  const seek = screen.getByRole("slider", { name: "Seek" });
  expect(seek.closest(".reader-transport")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Listen" }));
  expect(reader?.getAttribute("data-mode")).toBe("listen");
  expect(reader?.querySelector(".record-play")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Read" }));
  expect(reader?.getAttribute("data-mode")).toBe("read");
  expect(container.querySelector("audio")).toBe(audio);
});

describe("PlayerView transcript tools", () => {
  beforeEach(() => {
    playerMocks.state.lineCount = 3;
  });

  it(
    "attributes heard lines to the " +
      "transcript language on older " +
      "recordings",
    async () => {
      const { media } = await mount({ selected: { ...episode, lang: null } });
      media.metadata();
      play();
      for (const second of [1, 2, 3, 4, 5, 6]) media.at(second);
      await flush();
      expect(playerMocks.state.enqueued).toContainEqual({
        kind: "heardText",
        payload: expect.objectContaining({ lang: "es", text: "hola" }),
      });
    },
  );

  it("keeps only the replacement transcript's translation", async () => {
    const source = await import("../../lib/audioSource");
    const { SubtitleTranslationLoader } =
      await import("../../lib/subtitleTranslation");
    const sidecar = await source.resolveSidecar(episode);
    const load = vi.spyOn(SubtitleTranslationLoader.prototype, "load");
    const fetch = vi.spyOn(source, "resolveSidecar");
    let finish!: (value: string) => void;
    const first = new Promise<string>((resolve) => (finish = resolve));
    try {
      fetch
        .mockResolvedValueOnce({ ...sidecar, captionTrust: "auto" })
        .mockResolvedValueOnce({ ...sidecar, captionTrust: "human" });
      load.mockReturnValueOnce(first).mockResolvedValue("New translation");
      localStorage.removeItem("savi.player.translations");
      const { rerender } = await mount({
        selected: { ...episode, lang: "en" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Player settings" }));
      fireEvent.click(screen.getByText("Transcript display"));
      expect(await screen.findByText("Auto-generated captions")).toBeTruthy();
      fireEvent.click(
        screen.getByRole("switch", { name: "Show translations" }),
      );
      expect(load).toHaveBeenCalledWith("es", "en", "hola");
      load.mockClear();
      rerender(
        <PlayerView
          episode={{ ...episode, captureId: "cap-2" }}
          onBack={() => {}}
          onSynthesis={() => {}}
        />,
      );
      await flush();
      expect(load).toHaveBeenCalledWith("es", "en", "hola");
      await act(async () => finish("Old translation"));
      expect(screen.queryByText("Old translation")).toBeNull();
      expect(screen.getAllByText("New translation")).toHaveLength(3);
    } finally {
      localStorage.removeItem("savi.player.translations");
      load.mockRestore();
      fetch.mockRestore();
    }
  });

  it("never caches late translations from a replaced track", async () => {
    const { api } = await import("../../lib/instances");
    const { ReadingStudyCache } = await import("../../lib/readingStudyCache");
    const cache = new Map<string, string>();
    const read = vi
      .spyOn(ReadingStudyCache.prototype, "translation")
      .mockImplementation(async (_from, _to, text) => cache.get(text));
    const save = vi
      .spyOn(ReadingStudyCache.prototype, "saveTranslation")
      .mockImplementation(async (_from, _to, text, value) => {
        cache.set(text, value);
        return true;
      });
    let release!: () => void;
    const first = new Promise<void>((resolve) => (release = resolve));
    const translate = vi.mocked(api.translate);
    translate.mockImplementationOnce(async () => {
      await first;
      return { text: "Old translation", provider: "fixture" };
    });
    translate.mockResolvedValue({ text: "Current", provider: "fixture" });
    try {
      playerMocks.state.lineCount = 1;
      localStorage.setItem("savi.player.translations", "1");
      const { rerender } = await mount();
      expect(translate).toHaveBeenCalledWith("hola", "en", "es");
      const switchTo = (captureId: string) =>
        rerender(
          <PlayerView
            episode={{ ...episode, captureId }}
            onBack={() => {}}
            onSynthesis={() => {}}
          />,
        );
      switchTo("second");
      expect(await screen.findByText("Current")).toBeTruthy();
      await act(async () => release());
      expect(screen.queryByText("Old translation")).toBeNull();
      switchTo("third");
      await flush();
      expect(cache.get("hola")).toBe("Current");
      expect(screen.getByText("Current")).toBeTruthy();
      expect(translate).toHaveBeenCalledTimes(2);
      expect(save).toHaveBeenCalledTimes(1);
    } finally {
      release();
      localStorage.removeItem("savi.player.translations");
      translate.mockReset();
      read.mockRestore();
      save.mockRestore();
    }
  });

  it("keeps a word dialog only on the selected caption track", async () => {
    const { offlineReadingDictionary } =
      await import("../../lib/offlineReadingDictionary");
    const lookup = vi.spyOn(offlineReadingDictionary, "lookup");
    const longest = vi.spyOn(offlineReadingDictionary, "longest");
    lookup.mockResolvedValue({ lang: "ja", term: "少佐", entries: [] });
    longest.mockResolvedValue(null);
    try {
      playerMocks.state.firstLine = "少佐の許可。";
      const selected = { ...episode, source: "daemon" as const, lang: "ja" };
      const { rerender, container } = await mount({ selected });
      expect(container.querySelector(".line-text")?.getAttribute("lang")).toBe(
        selected.lang,
      );
      fireEvent.click(screen.getByRole("button", { name: "少佐" }));
      const dialog = () => screen.queryByRole("dialog", { name: "少佐" });
      await waitFor(() => expect(dialog()).toBeTruthy());
      const switchTo = (captureId: string) =>
        rerender(
          <PlayerView
            episode={{ ...selected, captureId }}
            onBack={() => {}}
            onSynthesis={() => {}}
          />,
        );
      switchTo("cap-1");
      await flush();
      expect(dialog()).toBeTruthy();
      playerMocks.state.firstLine = "猫です。";
      switchTo("cap-2");
      await flush();
      expect(container.querySelector(".line-text")?.textContent).toContain(
        playerMocks.state.firstLine,
      );
      expect(dialog()).toBeNull();
    } finally {
      lookup.mockRestore();
      longest.mockRestore();
    }
  });

  it("excludes sound labels from synced listening history", async () => {
    playerMocks.state.firstLine = "（エンジン音）";
    const { media } = await mount({ selected: { ...episode, lang: "ja" } });
    media.metadata();
    play();
    for (let second = 1; second <= 16; second++) media.at(second);
    await flush();
    const lines = playerMocks.state.enqueued
      .filter((e) => e.kind === "heardText")
      .map((e) => (e.payload as { text: string }).text);
    expect(lines).toEqual(["line 1"]);
  });

  it("defines Japanese words without episode analysis", async () => {
    const { offlineReadingDictionary } =
      await import("../../lib/offlineReadingDictionary");
    const watch = await import("../../lib/watchReview");
    const send = vi
      .spyOn(watch, "watchReviewRequest")
      .mockImplementation(async (_path, method, body) => {
        if (method === "GET") return { items: [] };
        if (method === "POST") return { ...(body as object), id: "first" };
        return { id: "first", state: "scheduled" };
      });
    const lookup = vi.spyOn(offlineReadingDictionary, "lookup");
    lookup.mockResolvedValue({
      lang: "ja",
      term: "少佐",
      entries: [
        {
          kanji: ["少佐"],
          readings: ["しょうさ"],
          senses: [{ pos: ["noun"], glosses: ["major"] }],
        },
      ],
    });
    try {
      vi.spyOn(offlineReadingDictionary, "longest").mockResolvedValue(null);
      playerMocks.state.firstLine = "少佐の許可。";
      const { container } = await mount({
        selected: { ...episode, source: "daemon", lang: "ja" },
      });
      const word = screen.getByRole("button", { name: "少佐" });
      expect(word.classList.contains("w-new")).toBe(false);
      expect(container.querySelector(".line-text")?.textContent).toContain(
        playerMocks.state.firstLine,
      );
      fireEvent.click(word);
      await waitFor(
        () => {
          const sheet = screen.getByRole("dialog", { name: "少佐" });
          expect(sheet.textContent).toContain("major");
        },
        { timeout: 8000 },
      );
      expect(lookup).toHaveBeenCalledWith("ja", "少佐");
      const dialog = screen.getByRole("dialog", { name: "少佐" });
      expect(dialog.textContent).not.toContain("Export to Anki");
      expect(dialog.textContent).toContain("Choose a word or phrase");
      expect(dialog.textContent).toContain("Ask a follow-up");
      expect(dialog.textContent).toContain("Show examples and AI explanation");
      expect(dialog.textContent).toContain("Learn this word");
      fireEvent.click(screen.getByRole("button", { name: "Save word" }));
      const bookmark = await screen.findByRole("button", {
        name: "Remove from Saved",
      });
      expect(bookmark.getAttribute("aria-pressed")).toBe("true");
      expect(bookmark.hasAttribute("disabled")).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Learn this word" }));
      expect(
        (await screen.findByRole("button", { name: "In review" })).hasAttribute(
          "disabled",
        ),
      ).toBe(true);
      expect(
        send.mock.calls.filter((c) => c[1] !== "GET").map((c) => c[1]),
      ).toEqual(["POST", "PUT"]);
      expect(playerMocks.state.enqueued).toEqual([]);

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Close 少佐" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Player settings" }));
      const settings = within(
        screen.getByRole("dialog", { name: "Player settings" }),
      );
      fireEvent.click(settings.getByText("Transcript display"));
      fireEvent.click(
        await settings.findByRole("checkbox", {
          name: "Show Anki export in word study",
        }),
      );
      fireEvent.click(
        settings.getByRole("button", { name: "Close Player settings" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "少佐" }));
      expect(
        within(screen.getByRole("dialog", { name: "少佐" })).getByText(
          "Export to Anki",
        ),
      ).toBeTruthy();
    } finally {
      send.mockRestore();
      lookup.mockRestore();
      vi.mocked(offlineReadingDictionary.longest).mockRestore();
    }
  });

  it("retries an unavailable analyzer from Player settings", async () => {
    await mount({ selected: { ...episode, source: "daemon" } });
    fireEvent.click(screen.getByRole("button", { name: "Player settings" }));
    const settings = within(
      screen.getByRole("dialog", { name: "Player settings" }),
    );
    fireEvent.click(settings.getByText("Transcript display"));
    expect(settings.queryByRole("button", { name: "Colors" })).toBeNull();
    const retry = await settings.findByRole("button", {
      name: "Retry word tools",
    });
    playerMocks.state.annotations = {
      lang: "es",
      lines: [{ index: 0, tokens: [{ text: "hola", lemma: "hola" }] }],
    };
    fireEvent.click(retry);
    const colors = await settings.findByRole("button", { name: "Colors" });
    expect(colors).toBeTruthy();
    expect(
      settings.queryByRole("button", { name: "Retry word tools" }),
    ).toBeNull();
  });

  it("offers colors for Spanish annotations without readings", async () => {
    playerMocks.state.annotations = {
      lang: "es",
      lines: [{ index: 0, tokens: [{ text: "hola", lemma: "hola" }] }],
    };
    await mount({ selected: { ...episode, source: "daemon" } });
    fireEvent.click(screen.getByRole("button", { name: "Player settings" }));
    fireEvent.click(screen.getByText("Transcript display"));
    expect(await screen.findByRole("button", { name: "Colors" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Furigana" })).toBeNull();
  });

  it("reuses annotated words while the player controls change", async () => {
    const annotation = await import("../../lib/annotation");
    const colors = vi.spyOn(annotation, "wordClass");
    try {
      playerMocks.state.annotations = {
        lang: "es",
        lines: Array.from({ length: 3 }, (_, index) => ({
          index,
          tokens: [{ text: index ? `line ${index}` : "hola", lemma: "hola" }],
        })),
      };
      await mount({ selected: { ...episode, source: "daemon" } });
      expect(colors.mock.calls.length).toBeGreaterThanOrEqual(3);
      colors.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Player settings" }));
      fireEvent.click(screen.getByText("Transcript display"));
      const toggle = await screen.findByRole("button", { name: "Colors" });
      expect(colors).not.toHaveBeenCalled();
      fireEvent.click(toggle);
      fireEvent.click(toggle);
      expect(colors.mock.calls.length).toBeGreaterThanOrEqual(3);
    } finally {
      colors.mockRestore();
    }
  });

  it("ignores stale tokens with the same cue number", async () => {
    playerMocks.state.annotations = {
      lang: "es",
      lines: [{ index: 0, tokens: [{ text: "adiós", lemma: "adiós" }] }],
    };
    await mount({ selected: { ...episode, source: "daemon" } });
    expect(screen.getByText("hola")).toBeTruthy();
    expect(screen.queryByText("adiós")).toBeNull();
  });

  it("toggles readings when a later line contains kanji", async () => {
    playerMocks.state.firstLine = "あ";
    playerMocks.state.secondLine = "猫";
    playerMocks.state.annotations = {
      lang: "ja",
      lines: [
        { index: 0, tokens: [{ text: "あ" }] },
        { index: 1, tokens: [{ text: "猫", reading: "ねこ", lemma: "猫" }] },
      ],
    };
    const { container } = await mount({
      selected: { ...episode, source: "daemon", lang: "ja" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Player settings" }));
    fireEvent.click(screen.getByText("Transcript display"));
    const toggle = await screen.findByRole("button", { name: "Furigana" });
    expect(container.querySelector("rt")?.textContent).toBe("ねこ");
    fireEvent.click(toggle);
    expect(container.querySelector("rt")).toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(container.querySelector("rt")?.textContent).toBe("ねこ");
  });
});
