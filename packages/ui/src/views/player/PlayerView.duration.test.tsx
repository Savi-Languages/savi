// @vitest-environment jsdom
import {
  installPlayerFixture,
  playerMocks,
  episode,
  flush,
  setVisibility,
  mount,
  local,
  play,
} from "./playerTestFixture";
import PlayerView from "../PlayerView";
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

installPlayerFixture();

describe(
  "PlayerView with a length the element " +
    "doesn't know yet (unindexed fragmented MP4)",
  () => {
    it(
      "a saved spot beyond what has loaded is held — " +
        "not reset to 0 — and applied once reachable",
      async () => {
        playerMocks.state.storage.setItem(
          "savi.pos:cap-1",
          JSON.stringify({
            positionMs: 600_000,
            durationMs: 1_200_000,
            updatedAtMs: Date.now() - 1_000,
          }),
        );
        const { media } = await mount();
        media.m.duration = 30; // Android Chrome: 0:30 known so far
        media.metadata();
        await flush();
        expect(media.m.currentTime).toBe(0); // can't seek there yet…
        media.at(0);
        setVisibility("hidden");
        await flush();
        // …and the wait never saves 0
        expect(local()?.positionMs).toBe(600_000);
        setVisibility("visible");
        media.grow(90);
        expect(media.m.currentTime).toBe(0);
        media.grow(700);
        await flush();
        expect(media.m.currentTime).toBe(600);
      },
    );

    it(
      "dragging past what has loaded is held and " +
        "applied when the element can get there",
      async () => {
        const { media } = await mount();
        media.m.duration = 30;
        media.metadata();
        await flush();
        fireEvent.change(screen.getByLabelText("Seek"), {
          target: { value: "900000" },
        });
        expect(media.m.currentTime).toBe(0);
        expect((screen.getByLabelText("Seek") as HTMLInputElement).value).toBe(
          "900000",
        );
        media.grow(1_000);
        await flush();
        expect(media.m.currentTime).toBe(900);
      },
    );

    it(
      "the seek bar spans the episode's " + "known length from the start",
      async () => {
        const { media } = await mount();
        media.m.duration = 30;
        media.metadata();
        await flush();
        expect((screen.getByLabelText("Seek") as HTMLInputElement).max).toBe(
          "1200000",
        );
      },
    );

    it(
      "a hold the file can never satisfy is " +
        "dropped once the whole file is read",
      async () => {
        // The library's length overstated the file (e.g. a rebuilt, shorter
        // take).
        playerMocks.state.storage.setItem(
          "savi.pos:cap-1",
          JSON.stringify({
            positionMs: 600_000,
            durationMs: 1_200_000,
            updatedAtMs: Date.now() - 1_000,
          }),
        );
        const { media } = await mount();
        media.m.duration = 30;
        media.metadata();
        media.grow(500);
        media.fullyBuffered();
        await flush();
        // Like resumePositionMs for a spot past the end: start fresh — and the
        // player is usable again (saves are no longer held back).
        play();
        media.at(10);
        vi.setSystemTime(Date.now() + 6_000); // past the 5 s save throttle
        media.at(20);
        await flush();
        expect(local()?.positionMs).toBe(20_000);
      },
    );
  },
);

describe("PlayerView Drive length", () => {
  it("never starts a network stream for a saved copy", async () => {
    playerMocks.state.stream.supported = true;
    const selected = { ...episode, playback: "saved" as const };
    const source = await import("../../lib/audioSource");
    const audio = vi.spyOn(source, "resolveAudioUrl");
    const transcript = vi.spyOn(source, "resolveSidecar");
    await mount({ selected });
    expect(playerMocks.state.stream.instances).toHaveLength(0);
    expect(audio).toHaveBeenCalledWith(selected);
    expect(transcript).toHaveBeenCalledWith(selected);
  });

  it("extends a stale duration from the opened Drive sidecar", async () => {
    const selected = { ...episode, durationMs: 10_000 };
    const source = await import("../../lib/audioSource");
    const sidecar = vi.spyOn(source, "resolveSidecar");
    await mount({ selected });
    expect(
      screen.getByRole("slider", { name: "Seek" }).getAttribute("max"),
    ).toBe("1195000");
    expect(sidecar).toHaveBeenCalledExactlyOnceWith(selected);
    expect(selected.durationMs).toBe(10_000);
  });

  it("resumes and seeks when a late sidecar extends MSE length", async () => {
    playerMocks.state.stream.supported = true;
    playerMocks.state.stream.legacyDuration = true;
    const selected = { ...episode, durationMs: 20_000 };
    const source = await import("../../lib/audioSource");
    const sidecar = await source.resolveSidecar(selected);
    let finish!: (value: typeof sidecar) => void;
    vi.spyOn(source, "resolveSidecar").mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    playerMocks.state.storage.setItem(
      "savi.pos:cap-1",
      JSON.stringify({
        positionMs: 120_000,
        durationMs: 1_200_000,
        updatedAtMs: Date.now() - 1000,
      }),
    );
    const { media } = await mount({ selected });
    playerMocks.state.stream.extendDuration = (ms) => media.grow(ms / 1000);
    media.m.duration = 20;
    await act(async () => {
      media.streamMetadata();
    });
    await flush();
    expect(media.m.currentTime).toBe(0);

    await act(async () => {
      finish(sidecar);
    });
    await flush();
    expect(media.m.currentTime).toBe(120);
    await act(async () => {
      fireEvent.change(screen.getByRole("slider", { name: "Seek" }), {
        target: { value: "180000" },
      });
    });
    await flush();
    expect(media.m.currentTime).toBe(180);
  });

  it.each([
    {
      label: "resumes at 0:19 when the sidecar reveals a 3:00 stream",
      legacy: true,
      durationMs: 180_000,
      userSeek: false,
      expected: 19,
    },
    {
      label: "starts fresh when the sidecar confirms the end at 0:20",
      legacy: true,
      durationMs: 20_000,
      userSeek: false,
      expected: 0,
    },
    {
      label: "keeps a user seek made before the sidecar arrives",
      legacy: true,
      durationMs: 180_000,
      userSeek: true,
      expected: 8,
    },
    {
      label: "starts fresh when the indexed end arrives before the sidecar",
      legacy: false,
      durationMs: 180_000,
      userSeek: false,
      expected: 0,
    },
    {
      label: "starts fresh when the indexed end arrives after the sidecar",
      legacy: false,
      durationMs: 180_000,
      userSeek: false,
      expected: 0,
      sidecarFirst: true,
    },
  ])(
    "$label",
    async ({ legacy, durationMs, userSeek, expected, sidecarFirst }) => {
      playerMocks.state.stream.supported = true;
      playerMocks.state.stream.legacyDuration = legacy;
      playerMocks.state.stream.declaredDurationMs = legacy ? null : 20_000;
      const selected = { ...episode, durationMs: 20_000 };
      const source = await import("../../lib/audioSource");
      const sidecar = await source.resolveSidecar(selected);
      let finish!: (value: typeof sidecar) => void;
      vi.spyOn(source, "resolveSidecar").mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      playerMocks.state.storage.setItem(
        "savi.pos:cap-1",
        JSON.stringify({
          positionMs: 19_000,
          durationMs,
          updatedAtMs: Date.now() - 1000,
        }),
      );

      const deliverSidecar = () =>
        act(async () => {
          finish({
            ...sidecar,
            lines: [{ ...sidecar.lines[0], endMs: durationMs }],
          });
        });
      const { media } = await mount({ selected });
      if (legacy)
        playerMocks.state.stream.extendDuration = (ms) => media.grow(ms / 1000);
      if (sidecarFirst) await deliverSidecar();
      media.m.duration = 20;
      await act(async () => {
        media.streamMetadata();
        media.grow(20);
      });
      expect(media.m.currentTime).toBe(0);
      if (userSeek) {
        await act(async () => {
          fireEvent.change(screen.getByRole("slider", { name: "Seek" }), {
            target: { value: "8000" },
          });
        });
        expect(media.m.currentTime).toBe(8);
      }

      if (!sidecarFirst) await deliverSidecar();
      expect(media.m.currentTime).toBe(expected);
      expect(
        screen.getByRole("slider", { name: "Seek" }).getAttribute("max"),
      ).toBe(String(legacy ? durationMs : 20_000));
    },
  );

  it("bounds an in-flight scrub when the Drive index arrives", async () => {
    playerMocks.state.stream.supported = true;
    let releaseIndex!: () => void;
    playerMocks.state.stream.startGate = new Promise<void>((resolve) => {
      releaseIndex = resolve;
    });

    const { media } = await mount({
      selected: { ...episode, durationMs: 20_000 },
    });
    const seek = screen.getByRole("slider", { name: "Seek" });
    expect(seek.getAttribute("max")).toBe("1195000");
    fireEvent.pointerDown(seek);
    fireEvent.change(seek, { target: { value: "120000" } });

    playerMocks.state.stream.declaredDurationMs = 20_000;
    await act(async () => {
      releaseIndex();
    });
    expect(seek.getAttribute("max")).toBe("20000");
    media.m.duration = 20;
    await act(async () => {
      media.streamMetadata();
      fireEvent.pointerUp(seek);
    });
    expect(media.m.currentTime).toBe(20);
  });

  const mountBeforeDriveIndex = async () => {
    playerMocks.state.stream.supported = true;
    let releaseIndex!: () => void;
    playerMocks.state.stream.startGate = new Promise<void>((resolve) => {
      releaseIndex = resolve;
    });
    const selected = { ...episode, durationMs: 20_000 };
    const source = await import("../../lib/audioSource");
    const sidecar = await source.resolveSidecar(selected);
    vi.spyOn(source, "resolveSidecar").mockResolvedValue({
      ...sidecar,
      lines: [{ ...sidecar.lines[0], endMs: 180_000 }],
    });
    return { ...(await mount({ selected })), selected, releaseIndex };
  };

  it.each([
    { label: "clamps a queued keyboard seek", newerMs: null, expected: 20 },
    { label: "keeps the newer keyboard seek", newerMs: 8_000, expected: 8 },
    {
      label: "clamps a seek held by an already-ready element",
      newerMs: null,
      expected: 20,
      readyFirst: true,
    },
  ])(
    "$label when the Drive index arrives",
    async ({ newerMs, expected, readyFirst }) => {
      const { media, releaseIndex } = await mountBeforeDriveIndex();
      const seek = screen.getByRole("slider", { name: "Seek" });
      expect(seek.getAttribute("max")).toBe("180000");
      fireEvent.change(seek, { target: { value: "120000" } });
      if (newerMs !== null) {
        fireEvent.change(seek, { target: { value: String(newerMs) } });
      }
      media.m.duration = 20;
      if (readyFirst) {
        await act(async () => {
          media.streamMetadata();
        });
      }
      expect(media.m.currentTime).toBe(0);

      playerMocks.state.stream.declaredDurationMs = 20_000;
      await act(async () => {
        releaseIndex();
      });
      await act(async () => {
        if (readyFirst) media.grow(20);
        else media.streamMetadata();
      });
      expect(media.m.currentTime).toBe(expected);
    },
  );

  it("does not apply a queued seek to a different Drive capture", async () => {
    const { media, releaseIndex, rerender, selected } =
      await mountBeforeDriveIndex();
    fireEvent.change(screen.getByRole("slider", { name: "Seek" }), {
      target: { value: "120000" },
    });

    playerMocks.state.stream.startGate = null;
    playerMocks.state.stream.declaredDurationMs = 20_000;
    await act(async () => {
      rerender(
        <PlayerView
          episode={{ ...selected, captureId: "other-capture" }}
          onBack={() => {}}
          onSynthesis={() => {}}
        />,
      );
    });
    media.m.duration = 20;
    await act(async () => {
      releaseIndex();
      media.streamMetadata();
    });
    expect(media.m.currentTime).toBe(0);
  });

  it("keeps a local estimate longer than the transcript", async () => {
    const selected = {
      ...episode,
      source: "daemon" as const,
      durationMs: 10_000,
    };
    const source = await import("../../lib/audioSource");
    const sidecar = await source.resolveSidecar(selected);
    vi.spyOn(source, "resolveSidecar").mockResolvedValueOnce({
      ...sidecar,
      lines: sidecar.lines.slice(0, 1),
    });
    await mount({ selected });
    expect(
      screen.getByRole("slider", { name: "Seek" }).getAttribute("max"),
    ).toBe("10000");
  });

  it("extends a short local estimate to the transcript end", async () => {
    await mount({
      selected: { ...episode, source: "daemon", durationMs: 10_000 },
    });
    expect(
      screen.getByRole("slider", { name: "Seek" }).getAttribute("max"),
    ).toBe("1195000");
  });
});
