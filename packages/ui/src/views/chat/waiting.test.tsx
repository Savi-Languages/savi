// @vitest-environment jsdom
// The two waits a scene has, and what each one says while it waits.
//
// Transcription: after the microphone was released, the box looked exactly as
// it does when nothing is happening, so learners took the wait for a failure
// and spoke again.
//
// The debrief: a reply that came back unusable was dropped as `null`, and the
// screen quietly lost its look back with nothing saying why.

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  transcribe: vi.fn(),
  complete: vi.fn(),
}));

vi.mock("../../lib/instances", () => ({
  api: { transcribe: mocks.transcribe },
}));
// A press that is always long enough, released whenever the test says.
vi.mock("../../lib/chat/pushToTalk", () => ({
  createPushToTalk: () => {
    let held = false;
    return {
      press: () => void (held = true),
      release: async () => {
        const was = held;
        held = false;
        return was
          ? { kind: "clip", blob: new Blob([new Uint8Array(2000)]) }
          : { kind: "idle" };
      },
      held: () => held,
      cancel: () => void (held = false),
    };
  },
}));
vi.mock("../../lib/chat/llm", () => ({
  cloudLlm: () => ({ complete: mocks.complete }),
}));

import ChatComposer from "./ChatComposer";
import SceneDebrief from "./SceneDebrief";

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("waiting for a transcript", () => {
  function composer() {
    render(
      <ChatComposer
        lang="es"
        busy={false}
        sttAvailable
        speakByDefault={false}
        onAct={() => {}}
        onAskHow={() => {}}
        onSttUnavailable={() => {}}
      />,
    );
    return {
      box: () => screen.getByRole("textbox") as HTMLTextAreaElement,
      mic: () =>
        screen.getByRole("button", { name: /hold to speak|transcribing/i }),
      /** Press and release. One element: its label changes mid-press. */
      speak: async () => {
        const mic = screen.getByRole("button", { name: "Hold to speak" });
        fireEvent.mouseDown(mic);
        await act(async () => {
          fireEvent.mouseUp(mic);
        });
      },
    };
  }

  it("says it is transcribing until the words arrive", async () => {
    const words = deferred<{ text: string }>();
    mocks.transcribe.mockReturnValue(words.promise);
    const ui = composer();

    await ui.speak();

    // Waiting is visibly different from idle, in three places.
    expect(screen.getByRole("status").textContent).toMatch(/transcribing/i);
    expect(ui.mic().getAttribute("aria-label")).toBe("Transcribing");
    expect((ui.mic() as HTMLButtonElement).disabled).toBe(true);
    expect(ui.box().readOnly).toBe(true);
    expect(ui.box().getAttribute("aria-busy")).toBe("true");
    expect(
      (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    await act(async () => {
      words.resolve({ text: "Hola, buenas" });
      await words.promise;
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(ui.box().value).toBe("Hola, buenas");
    expect(ui.box().readOnly).toBe(false);
    expect(ui.mic().getAttribute("aria-label")).toBe("Hold to speak");
  });

  it("appends to what was already typed, never over it", async () => {
    mocks.transcribe.mockResolvedValue({ text: "otra cosa" });
    const ui = composer();
    fireEvent.change(ui.box(), { target: { value: "Quiero" } });
    await ui.speak();
    expect(ui.box().value).toBe("Quiero otra cosa");
  });

  it("stops waiting when transcription fails, and says why", async () => {
    mocks.transcribe.mockRejectedValue(
      Object.assign(new Error("upstream"), { status: 502 }),
    );
    const ui = composer();
    await ui.speak();
    expect(screen.queryByRole("status")).toBeNull();
    expect(ui.box().readOnly).toBe(false);
    expect(document.body.textContent).toMatch(/could not be transcribed/i);
  });
});

describe("the look back after a scene", () => {
  const scene = {
    id: "s1",
    lang: "es",
    brief: { goal: "Buy tools.", cast: [], beats: [], lexicon: [] },
    transcript: [],
    coverage: { lexicon: [], surfaced: {} },
  } as never;

  function debrief() {
    render(
      <SceneDebrief
        scene={scene}
        ending={{ outcome: "abandoned" }}
        targetLangName="Spanish"
        narrationLangName="English"
        busy={false}
        onKeepGoing={() => {}}
        onNewScene={() => {}}
      />,
    );
  }
  const reply = (text: string) => ({
    text,
    truncated: false,
    provider: "p",
    model: "m",
  });

  it("names an unusable reply instead of silently dropping it", async () => {
    mocks.complete.mockResolvedValue(reply("I'm sorry, I can't help."));
    await act(async () => debrief());
    expect(screen.queryByRole("status")).toBeNull();
    expect(document.body.textContent).toMatch(
      /could not be written|could not be used/i,
    );
    expect(
      screen.getByRole("button", { name: /try the look back again/i }),
    ).toBeTruthy();
  });

  it("names a failed call too, and retries on request", async () => {
    mocks.complete
      .mockRejectedValueOnce(new Error("every provider failed"))
      .mockResolvedValueOnce(
        reply(JSON.stringify({ summary: "Bien hecho.", notes: [] })),
      );
    await act(async () => debrief());
    expect(document.body.textContent).toMatch(/could not be written/i);

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: /try the look back again/i }),
      );
    });
    expect(mocks.complete).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain("Bien hecho.");
    expect(document.body.textContent).not.toMatch(/could not be written/i);
  });

  it("shows a status while it waits", async () => {
    mocks.complete.mockReturnValue(new Promise(() => {}));
    debrief();
    expect(screen.getByRole("status").textContent).toMatch(/looking back/i);
  });
});
