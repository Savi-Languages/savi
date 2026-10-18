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

  // ── Saves belong to their own scene ──────────────────────────────────────

  const turnResult = (state: SceneState, say: string) => ({
    state,
    beats: [said(`a${state.turn}-${state.id}`, "agent", say)],
    glossed: {},
    glossFault: null,
    replan: null,
    diagnostics: [],
  });
  const appendsTo = () =>
    mocks.appendChatTurn.mock.calls.map(
      (c) => [c[0] as string, JSON.stringify(c[1])] as const,
    );

  it("never sends one scene's turns under another's id", async () => {
    // The reviewer's probe: hold A's head save, play a turn, leave A, start
    // B, fail B's first append, then release A's head. A's pending flush read
    // the hook's ONE queue — by then B's — and sent B's dialogue under A's
    // id, deleting it from B's retries.
    const headA = deferredTurn();
    mocks.saveChatSession.mockReturnValueOnce(headA.promise);
    const hook = await started();

    mocks.applyTurn.mockResolvedValueOnce(
      turnResult(scene({ turn: 1 }), "OLD SCENE"),
    );
    await act(() => hook.result.current.act({ mode: "speech", text: "Hola" }));
    act(() => hook.result.current.reset());

    mocks.planScene.mockResolvedValueOnce(scene({ id: "s2" }));
    await act(() => hook.result.current.start({} as never, "es"));
    mocks.appendChatTurn.mockRejectedValueOnce(new Error("offline"));
    mocks.applyTurn.mockResolvedValueOnce(
      turnResult(scene({ id: "s2", turn: 1 }), "NEW SCENE"),
    );
    await act(() => hook.result.current.act({ mode: "speech", text: "Sí" }));
    await act(async () => {});
    expect(hook.result.current.saveError?.code).toBe("scene_unsaved");

    await act(async () => {
      headA.resolve({});
      await headA.promise;
    });
    await act(async () => {});

    for (const [id, body] of appendsTo()) {
      if (body.includes("NEW SCENE")) expect(id).toBe("s2");
      if (body.includes("OLD SCENE")) expect(id).toBe("s1");
    }
    expect(appendsTo().some(([id, b]) => id === "s1" && /OLD/.test(b))).toBe(
      true,
    );
    // A's late success says nothing about B: B's notice stays up...
    expect(hook.result.current.saveError?.code).toBe("scene_unsaved");

    // ...and B's failed turn is still B's, retried before its next one.
    mocks.applyTurn.mockResolvedValueOnce(
      turnResult(scene({ id: "s2", turn: 2 }), "NEXT"),
    );
    await act(() => hook.result.current.act({ mode: "speech", text: "Y" }));
    await act(async () => {});
    const b = appendsTo().filter(([id]) => id === "s2");
    expect(b.filter(([, body]) => body.includes("NEW SCENE"))).toHaveLength(2);
    expect(b.at(-1)?.[1]).toContain("NEXT");
    expect(hook.result.current.saveError).toBeNull();
  });

  it("does not recreate a scene the server says was deleted", async () => {
    // Every append 404 rewrote the head and retried — including the one a
    // scene deleted on another device answers. The server now says 410.
    const hook = await started();
    expect(mocks.saveChatSession).toHaveBeenCalledOnce();
    mocks.appendChatTurn.mockRejectedValueOnce(
      Object.assign(new Error("gone"), { status: 410, code: "scene_deleted" }),
    );
    mocks.applyTurn.mockResolvedValueOnce(turnResult(scene({ turn: 1 }), "a"));
    await act(() => hook.result.current.act({ mode: "speech", text: "Hola" }));
    await act(async () => {});
    expect(mocks.saveChatSession).toHaveBeenCalledOnce();
    expect(hook.result.current.saveError?.code).toBe("scene_deleted");

    // Nothing more of it is written, turn or head.
    mocks.applyTurn.mockResolvedValueOnce(turnResult(scene({ turn: 2 }), "b"));
    await act(() => hook.result.current.act({ mode: "speech", text: "Sí" }));
    await act(async () => {});
    expect(mocks.appendChatTurn).toHaveBeenCalledOnce();
    expect(mocks.saveChatSession).toHaveBeenCalledOnce();
  });

  it("still rewrites a head that never landed (404)", async () => {
    const hook = await started();
    mocks.appendChatTurn.mockRejectedValueOnce(
      Object.assign(new Error("no such scene"), { status: 404 }),
    );
    mocks.applyTurn.mockResolvedValueOnce(turnResult(scene({ turn: 1 }), "a"));
    await act(() => hook.result.current.act({ mode: "speech", text: "Hola" }));
    await act(async () => {});
    expect(mocks.saveChatSession).toHaveBeenCalledTimes(2);
    expect(mocks.appendChatTurn).toHaveBeenCalledTimes(2);
    expect(hook.result.current.saveError).toBeNull();
  });

  it("does nothing for a turn landing after the page is gone", async () => {
    // The app's own navigation unmounts the page without calling `reset`,
    // and a turn landing afterwards still spoke, recorded and appended.
    mocks.planScene.mockResolvedValue(scene());
    const hook = renderHook(() =>
      useChatScene({ ...settings, voiceOut: true } as ChatSettings, langs),
    );
    await act(() => hook.result.current.start({} as never, "es"));
    const turn = deferredTurn();
    mocks.applyTurn.mockReturnValue(turn.promise);
    let pending!: Promise<void>;
    act(() => {
      pending = hook.result.current.act({ mode: "speech", text: "Hola" });
    });
    hook.unmount();
    mocks.enqueue.mockClear();
    await act(async () => {
      turn.resolve(turnResult(scene({ turn: 1 }), "¿Sí?"));
      await pending;
    });
    expect(mocks.speak).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.appendChatTurn).not.toHaveBeenCalled();
  });

  it("drops a first plan that lands after the learner left", async () => {
    // Reset during the initial plan let the plan restore the abandoned scene
    // and save it to the resume list.
    const plan = deferredTurn();
    mocks.planScene.mockReturnValue(plan.promise);
    const hook = renderHook(() => useChatScene(settings, langs));
    let pending!: Promise<void>;
    act(() => {
      pending = hook.result.current.start({} as never, "es");
    });
    act(() => hook.result.current.reset());
    await act(async () => {
      plan.resolve(scene());
      await pending;
    });
    expect(hook.result.current.scene).toBeNull();
    expect(hook.result.current.busy).toBe(false);
    expect(mocks.saveChatSession).not.toHaveBeenCalled();
  });

  it("drops a resume that lands after the page is gone", async () => {
    const read = deferredTurn();
    mocks.getChatSession.mockReturnValue(read.promise);
    const hook = renderHook(() => useChatScene(settings, langs));
    let pending!: Promise<void>;
    act(() => {
      pending = hook.result.current.resume("s1");
    });
    act(() => hook.result.current.reset());
    await act(async () => {
      read.resolve({});
      await pending.catch(() => {});
    });
    expect(hook.result.current.scene).toBeNull();
    expect(hook.result.current.error).toBeNull();
  });
});
