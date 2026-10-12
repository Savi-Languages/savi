// @vitest-environment jsdom
// The hook's races: a turn that lands after the learner has moved on, End
// pressed mid-turn, and a failed turn's line left on screen. The scene logic
// itself is mocked so each test decides exactly when a turn resolves.

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SceneState, TranscriptLine } from "./types";
import { createCast } from "./cast";

const mocks = vi.hoisted(() => ({
  planScene: vi.fn(),
  applyTurn: vi.fn(),
  continueScene: vi.fn(),
  saveChatSession: vi.fn(),
  appendChatTurn: vi.fn(),
  getChatSession: vi.fn(),
  enqueue: vi.fn(),
  drainSoon: vi.fn(),
  speak: vi.fn(),
}));

vi.mock("./scene", async (original) => ({
  ...(await original<typeof import("./scene")>()),
  planScene: mocks.planScene,
  applyTurn: mocks.applyTurn,
  continueScene: mocks.continueScene,
}));
vi.mock("../instances", () => ({
  api: {
    saveChatSession: mocks.saveChatSession,
    appendChatTurn: mocks.appendChatTurn,
    getChatSession: mocks.getChatSession,
  },
  queue: { enqueue: mocks.enqueue },
  drainSoon: mocks.drainSoon,
}));
vi.mock("../speech", () => ({ speak: mocks.speak, stopSpeaking: vi.fn() }));

import { useChatScene } from "./useChatScene";
import type { ChatSettings } from "./settings";

const persona = {
  id: "agent",
  name: "Lucía",
  role: "agent",
  voice: "v",
  knows: "k",
  wants: "w",
};

function scene(over: Partial<SceneState> = {}): SceneState {
  const brief = {
    title: "Check-in",
    setting: "A counter.",
    goal: "Check the bag.",
    opening: "You reach the counter.",
    cast: [persona],
    beats: [{ intent: "asks", pull: [] }],
    targets: [],
    lexicon: [],
  };
  return {
    id: "s1",
    lang: "es",
    brief,
    cast: createCast(brief.cast),
    transcript: [],
    coverage: { lexicon: [], surfaced: {} },
    present: ["agent"],
    turn: 0,
    outcome: null,
    startedAtMs: 1,
    ...over,
  };
}

const said = (id: string, speaker: string, say: string): TranscriptLine => ({
  id,
  speaker,
  say,
  did: "",
  atMs: 1,
});

const settings = {
  model: "",
  thresholds: undefined,
  npcTextWithAudio: true,
  voiceOut: false,
} as unknown as ChatSettings;
const langs = {
  targetLangName: "Spanish",
  narrationLangName: "English",
  glossLang: "en",
};

/** A turn that resolves when the test says so. */
function deferredTurn() {
  let resolve!: (v: unknown) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mocks.saveChatSession.mockResolvedValue({});
  mocks.appendChatTurn.mockResolvedValue({});
  mocks.enqueue.mockResolvedValue(undefined);
});
afterEach(() => vi.resetAllMocks());

async function started() {
  mocks.planScene.mockResolvedValue(scene());
  const hook = renderHook(() => useChatScene(settings, langs));
  await act(() => hook.result.current.start({} as never, "es"));
  return hook;
}

describe("useChatScene", () => {
  it("does not bring an old scene back when its turn lands late", async () => {
    const hook = await started();
    const turn = deferredTurn();
    mocks.applyTurn.mockImplementation(
      (_s, _a, _t, _p, onBeat: (l: TranscriptLine) => void) => {
        onBeat(said("p1", "player", "Hola"));
        return turn.promise;
      },
    );
    let pending!: Promise<void>;
    act(() => {
      pending = hook.result.current.act({ mode: "speech", text: "Hola" });
    });
    // The learner goes Back mid-turn.
    act(() => hook.result.current.reset());
    await act(async () => {
      turn.resolve({
        state: scene({ turn: 1 }),
        beats: [said("p1", "player", "Hola"), said("a1", "agent", "¿Sí?")],
        glossed: {},
        glossFault: null,
        replan: null,
        diagnostics: [],
      });
      await pending;
    });
    expect(hook.result.current.scene).toBeNull();
    expect(hook.result.current.beats).toEqual([]);
    expect(mocks.appendChatTurn).not.toHaveBeenCalled();
  });

  it("refuses End while a turn is in flight", async () => {
    const hook = await started();
    const turn = deferredTurn();
    mocks.applyTurn.mockReturnValue(turn.promise);
    act(() => {
      void hook.result.current.act({ mode: "speech", text: "Hola" });
    });
    act(() => hook.result.current.finish());
    expect(hook.result.current.ending).toBeNull();
    expect(mocks.appendChatTurn).not.toHaveBeenCalled();
  });

  it("takes a failed turn's line back off the screen", async () => {
    const hook = await started();
    mocks.applyTurn.mockImplementation(
      async (_s, _a, _t, _p, onBeat: (l: TranscriptLine) => void) => {
        onBeat(said("p1", "player", "Hola"));
        throw new Error("provider down");
      },
    );
    await act(() => hook.result.current.act({ mode: "speech", text: "Hola" }));
    expect(hook.result.current.beats).toEqual([]);
    expect(hook.result.current.error?.code).toBe("turn_failed");
  });

  it("sends every scene encounter it records", async () => {
    const hook = await started();
    mocks.applyTurn.mockResolvedValue({
      state: scene({ turn: 1 }),
      beats: [said("a1", "agent", "¿Sí?")],
      glossed: {},
      glossFault: null,
      replan: null,
      diagnostics: [],
    });
    await act(() => hook.result.current.act({ mode: "speech", text: "Hola" }));
    expect(mocks.enqueue).toHaveBeenCalled();
    await act(async () => {});
    expect(mocks.drainSoon).toHaveBeenCalledTimes(
      mocks.enqueue.mock.calls.length,
    );
  });

  it("keeps a failed turn and sends it before the next one", async () => {
    // A failed append was forgotten as soon as a later one succeeded — the
    // notice cleared, and the server was left holding seqs [0, 2].
    const hook = await started();
    const result = (turn: number) => ({
      state: scene({ turn }),
      beats: [said(`a${turn}`, "agent", "¿Sí?")],
      glossed: {},
      glossFault: null,
      replan: null,
      diagnostics: [],
    });
    mocks.appendChatTurn.mockRejectedValueOnce(new Error("offline"));
    mocks.applyTurn.mockResolvedValueOnce(result(1));
    await act(() => hook.result.current.act({ mode: "speech", text: "Hola" }));
    await act(async () => {});
    expect(hook.result.current.saveError?.code).toBe("scene_unsaved");

    mocks.applyTurn.mockResolvedValueOnce(result(2));
    await act(() => hook.result.current.act({ mode: "speech", text: "Sí" }));
    await act(async () => {});
    const seqs = mocks.appendChatTurn.mock.calls.map(
      (c) => (c[1] as { seq: number }).seq,
    );
    // The failed turn, retried; then it again with the new one, in order.
    expect(seqs).toEqual([0, 0, 1]);
    expect(hook.result.current.saveError).toBeNull();
  });

  it("retries a failed head rather than giving up on the scene", async () => {
    mocks.saveChatSession.mockRejectedValueOnce(new Error("store down"));
    const hook = await started();
    mocks.applyTurn.mockResolvedValueOnce({
      state: scene({ turn: 1 }),
      beats: [said("a1", "agent", "¿Sí?")],
      glossed: {},
      glossFault: null,
      replan: null,
      diagnostics: [],
    });
    await act(() => hook.result.current.act({ mode: "speech", text: "Hola" }));
    await act(async () => {});
    expect(mocks.saveChatSession).toHaveBeenCalledTimes(2);
    expect(mocks.appendChatTurn).toHaveBeenCalledOnce();
    expect(hook.result.current.saveError).toBeNull();
  });

  it("records a line as heard only once it actually sounds", async () => {
    // `chat:heard` was posted whether or not anything played — no voice for
    // the language, or a queued line stopped before its turn.
    mocks.planScene.mockResolvedValue(scene());
    const hook = renderHook(() =>
      useChatScene({ ...settings, voiceOut: true } as ChatSettings, langs),
    );
    await act(() => hook.result.current.start({} as never, "es"));
    mocks.applyTurn.mockResolvedValueOnce({
      state: scene({ turn: 1 }),
      beats: [said("a1", "agent", "¿Sí?")],
      glossed: {},
      glossFault: null,
      replan: null,
      diagnostics: [],
    });
    await act(() => hook.result.current.act({ mode: "speech", text: "Hola" }));
    await act(async () => {});
    const sources = () =>
      mocks.enqueue.mock.calls.map((c) => (c[1] as { source: string }).source);
    expect(sources()).not.toContain("chat:heard:s1");

    // The platform reports the utterance started.
    const opts = mocks.speak.mock.calls[0][2] as { onStart?: () => void };
    act(() => opts.onStart?.());
    expect(sources()).toContain("chat:heard:s1");
  });
});
