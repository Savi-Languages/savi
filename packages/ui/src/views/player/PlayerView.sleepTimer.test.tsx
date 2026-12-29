// @vitest-environment jsdom
import {
  installPlayerFixture,
  playerMocks,
  episode,
  flush,
  mount,
  play,
  armSleepTimer,
} from "./playerTestFixture";
import PlayerView from "../PlayerView";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

installPlayerFixture();

it("shares speed and timer across settings and transport", async () => {
  playerMocks.state.lineCount = 3;
  await mount();
  fireEvent.click(screen.getByRole("button", { name: "Player settings" }));
  const settings = within(
    screen.getByRole("dialog", { name: "Player settings" }),
  );
  fireEvent.click(settings.getByText("Speed and repeat"));
  fireEvent.change(
    await settings.findByRole("combobox", { name: "Playback speed" }),
    { target: { value: "1.25" } },
  );
  fireEvent.click(settings.getByRole("button", { name: "Sleep timer" }));
  fireEvent.click(settings.getByRole("button", { name: "15 min" }));
  fireEvent.click(
    settings.getByRole("button", { name: "Close Player settings" }),
  );

  expect(
    screen.getByRole("button", { name: "Playback speed 1.25×" }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: /Sleep timer: 15:00 remaining/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel timer" }));
  expect(screen.getByRole("button", { name: "Sleep timer" })).toBeTruthy();
});

for (const fallback of [false, true]) {
  const path = fallback ? "stream fallback" : "token recovery";
  it(`expiry stops pending ${path} until explicit Play`, async () => {
    playerMocks.state.stream.supported = fallback;
    const { media } = await mount();
    media.metadata();
    play();
    armSleepTimer();
    const audio = playerMocks.state.audio!;
    act(() => {
      // Expire before the source/token promise continuation can run.
      if (fallback) {
        playerMocks.state.stream.instances[0].opts.onFatal(
          new Error("offline"),
        );
      } else media.fail();
      vi.setSystemTime(Date.now() + 301_000);
      window.dispatchEvent(new Event("pageshow"));
    });
    await flush();
    act(() => media.metadata());
    expect(audio.play).toHaveBeenCalledOnce();
    expect(media.m.paused).toBe(true);
    play();
    expect(media.m.paused).toBe(false);
  });
}

it("sleep cancels an episode end waiting for the library", async () => {
  const { media, rerender } = await mount({ queueLoading: true });
  media.metadata();
  play();
  armSleepTimer();
  act(() => {
    media.end();
    vi.setSystemTime(Date.now() + 301_000);
    window.dispatchEvent(new Event("pageshow"));
  });
  await flush();
  const onEnded = vi.fn();
  rerender(
    <PlayerView
      episode={episode}
      onBack={() => {}}
      onSynthesis={() => {}}
      onEnded={onEnded}
    />,
  );
  expect(onEnded).not.toHaveBeenCalled();
});

it("explicit Play supersedes an overdue suspended timer", async () => {
  const { media } = await mount();
  media.metadata();
  armSleepTimer();
  vi.setSystemTime(Date.now() + 301_000);
  play();
  fireEvent.timeUpdate(playerMocks.state.audio!);
  expect(media.m.paused).toBe(false);
  expect(screen.getByRole("button", { name: "Sleep timer" })).toBeTruthy();
});

it("timer interruption of pending Play is a normal stop", async () => {
  const { media } = await mount();
  media.metadata();
  armSleepTimer();
  const audio = playerMocks.state.audio!;
  vi.mocked(audio.play).mockImplementationOnce(() => {
    media.m.paused = false;
    return new Promise<void>((_, reject) => {
      audio.addEventListener(
        "pause",
        () => reject(new DOMException("Interrupted", "AbortError")),
        { once: true },
      );
    });
  });
  vi.setSystemTime(Date.now() + 299_999);
  play();
  vi.setSystemTime(Date.now() + 2);
  fireEvent.play(audio);
  await flush();
  expect(media.m.paused).toBe(true);
  expect(
    screen.getByText("Sleep timer finished. Playback paused."),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry audio" })).toBeNull();
  play();
  expect(media.m.paused).toBe(false);
});

it("reports a genuine Play failure with an armed timer", async () => {
  const { media } = await mount();
  media.metadata();
  armSleepTimer();
  vi.mocked(playerMocks.state.audio!.play).mockRejectedValueOnce(
    new DOMException("Blocked", "NotAllowedError"),
  );
  play();
  await flush();
  expect(screen.getByRole("button", { name: "Retry audio" })).toBeTruthy();
});

it("ignores a queued timer pause after a fresh Play", async () => {
  const { media } = await mount();
  media.metadata();
  play();
  armSleepTimer();
  vi.setSystemTime(Date.now() + 301_000);
  fireEvent.timeUpdate(playerMocks.state.audio!);
  play();
  fireEvent.pause(playerMocks.state.audio!);
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
  expect(media.m.paused).toBe(false);
});

for (const activation of ["keyboard Escape", "keyboard preset", "pointer"]) {
  it(`arrow keys seek after ${activation} closes the timer`, async () => {
    const { container, media } = await mount();
    act(() => {
      media.metadata();
      media.at(1);
    });
    const trigger = screen.getByRole("button", { name: "Sleep timer" });
    trigger.focus();
    fireEvent.click(trigger);
    const preset = screen.getByRole("button", { name: "5 min" });
    preset.focus();
    fireEvent.keyDown(preset, { key: "ArrowRight" });
    expect(media.m.currentTime).toBe(1);
    if (activation === "keyboard Escape")
      fireEvent.keyDown(preset, { key: "Escape" });
    else fireEvent.click(preset, { detail: activation === "pointer" ? 1 : 0 });

    const focused =
      activation === "pointer"
        ? screen.getByRole("button", { name: /^Play$/ })
        : trigger;
    expect(document.activeElement).toBe(focused);
    expect(
      screen.queryByRole("group", { name: "Sleep timer options" }),
    ).toBeNull();
    const scrubber = container.querySelector("input[type=range]")!;
    fireEvent.keyDown(scrubber, { key: "ArrowRight" });
    expect(media.m.currentTime).toBe(1);
    if (activation !== "pointer") {
      fireEvent.keyDown(trigger, { key: "ArrowRight", altKey: true });
      fireEvent.keyDown(trigger, { key: " " });
      fireEvent.keyDown(trigger, { key: "Enter" });
      expect(media.m.currentTime).toBe(1);
      expect(media.m.paused).toBe(true);
    }
    fireEvent.keyDown(focused, { key: "ArrowRight" });
    expect(media.m.currentTime).toBe(11);
    fireEvent.keyDown(focused, { key: "ArrowLeft" });
    expect(media.m.currentTime).toBe(1);
  });
}

for (const fallback of [false, true]) {
  for (const overdue of [false, true]) {
    const path = fallback ? "stream fallback" : "token recovery";
    const outcome = overdue ? "stays paused after" : "resumes before";
    it(`${path} ${outcome} an unsampled deadline`, async () => {
      playerMocks.state.stream.supported = fallback;
      const { media } = await mount();
      act(() => media.metadata());
      play();
      armSleepTimer();
      const audio = playerMocks.state.audio!;
      if (overdue && !fallback) {
        // load() already paused the element, so pause() emits no event.
        vi.mocked(audio.pause).mockImplementationOnce(() => {
          expect(audio.paused).toBe(true);
        });
      }
      act(() => {
        if (fallback) {
          playerMocks.state.stream.instances[0].opts.onFatal(
            new Error("offline"),
          );
        } else media.fail();
        vi.setSystemTime(Date.now() + (overdue ? 301_000 : 299_000));
      });
      await flush();
      if (fallback) act(() => media.metadata());
      await flush();
      expect(audio.play).toHaveBeenCalledTimes(overdue ? 1 : 2);
      expect(media.m.paused).toBe(overdue);
      if (overdue) {
        expect(
          screen.getByText("Sleep timer finished. Playback paused."),
        ).toBeTruthy();
        play();
        expect(media.m.paused).toBe(false);
      }
    });
  }
}

it.each([
  { deadline: "active", overdue: false },
  { deadline: "overdue", overdue: true },
])(
  "Pause during automatic media recovery preserves an $deadline sleep deadline",
  async ({ overdue }) => {
    const source = await import("../../lib/audioSource");
    let releaseToken!: () => void;
    const token = new Promise<boolean>((resolve) => {
      releaseToken = () => resolve(true);
    });
    const prime = vi
      .spyOn(source, "primeServiceWorkerToken")
      .mockReturnValueOnce(token);
    try {
      const { media } = await mount();
      act(() => media.metadata());
      play();
      armSleepTimer();
      act(() => media.fail());
      const audio = playerMocks.state.audio!;
      expect(audio.error?.code).toBe(4);
      expect(prime).toHaveBeenCalledOnce();
      expect(audio.load).not.toHaveBeenCalled();

      if (overdue) vi.setSystemTime(Date.now() + 301_000);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      const timerStillArmed =
        screen.queryByRole("button", { name: /Sleep timer: .* remaining/ }) !==
        null;
      releaseToken();
      await flush();

      expect(audio.load).toHaveBeenCalledOnce();
      expect(audio.play).toHaveBeenCalledOnce();
      expect(media.m.paused).toBe(true);
      expect(timerStillArmed).toBe(true);
      if (overdue) {
        expect(
          screen.getByText("Sleep timer finished. Playback paused."),
        ).toBeTruthy();
      } else {
        expect(
          screen.getByRole("button", { name: /Sleep timer: .* remaining/ }),
        ).toBeTruthy();
      }
      play();
      expect(audio.play).toHaveBeenCalledTimes(2);
      expect(media.m.paused).toBe(false);
    } finally {
      prime.mockRestore();
    }
  },
);
