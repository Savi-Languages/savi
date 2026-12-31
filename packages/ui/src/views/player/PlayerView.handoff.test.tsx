// @vitest-environment jsdom
import {
  installPlayerFixture,
  playerMocks,
  episode,
  fakeMedia,
  flush,
  mount,
  local,
  play,
} from "./playerTestFixture";
import PlayerView from "../PlayerView";
import * as audioSource from "../../lib/audioSource";
import { configurePlaybackElement } from "../../lib/playbackElement";
import { PlaybackHandoff } from "../../lib/playbackHandoff";
import { positions } from "../../lib/instances";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { LibraryEpisode } from "../../lib/driveLibrary";

installPlayerFixture();

it("continues once when the queue arrives after the episode ends", async () => {
  const { media, rerender } = await mount({ queueLoading: true });
  const onEnded = vi.fn();
  act(() => {
    media.metadata();
    media.end();
  });
  const props = {
    episode,
    onBack: () => {},
    onSynthesis: () => {},
    nextEpisode: { ...episode, id: "next", captureId: "second" },
    onEnded,
  };
  rerender(<PlayerView {...props} />);
  rerender(<PlayerView {...props} minimized />);
  expect(onEnded).toHaveBeenCalledOnce();
});

it("saves the final compact position before dismissal", async () => {
  const view = await mount();
  const { media } = view;
  const audio = playerMocks.state.audio!;
  const props = { episode, onBack: () => {}, onSynthesis: () => {} };
  media.metadata();
  play();
  act(() => media.at(13.2));

  view.rerender(<PlayerView {...props} minimized onDismiss={view.unmount} />);
  expect(view.container.querySelector("audio")).toBe(audio);
  expect(media.m.paused).toBe(false);

  // The browser delivers pause asynchronously, after this view disappears.
  audio.pause = vi.fn(() => {
    media.m.paused = true;
    queueMicrotask(() => audio.dispatchEvent(new Event("pause")));
  });
  media.m.currentTime = 13.75;
  fireEvent.click(screen.getByRole("button", { name: "Close the player" }));
  expect(media.m.paused).toBe(true);
  expect(local()?.positionMs).toBe(13_750);
});

it("hands playback to Review and waits for Play after leaving", async () => {
  const view = await mount();
  const { media } = view;
  const props = { episode, onBack: () => {}, onSynthesis: () => {} };
  media.metadata();
  play();
  view.rerender(<PlayerView {...props} minimized competingAudio />);
  expect(media.m.paused).toBe(true);
  const disabled = screen.getByRole<HTMLButtonElement>("button", {
    name: "Playback paused during Review",
  });
  expect(disabled.disabled).toBe(true);

  view.rerender(<PlayerView {...props} minimized />);
  expect(media.m.paused).toBe(true);
  play();
  expect(media.m.paused).toBe(false);
});

async function mountPreview(
  source: LibraryEpisode["source"] = "drive",
  nativeAudio?: HTMLAudioElement,
  playback?: LibraryEpisode["playback"],
) {
  playerMocks.state.lineCount = 12;
  const handoff = new PlaybackHandoff();
  const owner = document.createElement("audio");
  const ownerMedia = fakeMedia(owner);
  ownerMedia.m.paused = false;
  handoff.registerOwner(() => owner.pause());
  const props = {
    episode: { ...episode, source, playback },
    onBack: () => {},
    onSynthesis: () => {},
    onPlayRequest: vi.fn(),
    handoff,
  };
  const view = render(<PlayerView {...props} preview />);
  const audio = nativeAudio ?? view.container.querySelector("audio")!;
  const media = fakeMedia(audio);
  await flush();
  return { ...view, audio, media, ownerMedia, props };
}

it.each(["saved", "original"] as const)(
  "resolves the selected %s audio for a daemon preview",
  async (choice) => {
    const { audio, props } = await mountPreview("daemon", undefined, choice);
    const url = choice === "saved" ? "blob:saved" : "/audio?original=1";
    const resolve = vi.spyOn(audioSource, "resolveAudioUrl");
    resolve.mockResolvedValueOnce({ url });
    play();
    await flush();
    expect(resolve).toHaveBeenCalledWith(props.episode, expect.anything());
    expect(audio.getAttribute("src")).toBe(url);
    expect(props.onPlayRequest).toHaveBeenCalledOnce();
  },
);

it("keeps playing the owner if the saved copy disappeared", async () => {
  const view = await mountPreview("daemon", undefined, "saved");
  vi.spyOn(audioSource, "resolveAudioUrl").mockRejectedValueOnce(Error());
  play();
  await flush();
  expect(view.audio.play).not.toHaveBeenCalled();
  expect(view.ownerMedia.m.paused).toBe(false);
  expect(view.props.onPlayRequest).not.toHaveBeenCalled();
});

it.each([
  { same: true, seek: false, expected: 71 },
  { same: true, seek: false, expected: 0 },
  { same: true, seek: true, expected: 61 },
  { same: false, seek: false, expected: 51 },
])(
  "hands off the right cue and position ($expected s)",
  async ({ same, seek, expected }) => {
    playerMocks.state.lineCount = 12;
    const handoff = new PlaybackHandoff();
    const selected: LibraryEpisode = {
      ...episode,
      source: "daemon",
      playback: "saved",
      captureId: same ? "cap-1" : "other",
    };
    const owner = await mount({ handoff, selected });
    act(() => owner.media.metadata());
    play();
    act(() => owner.media.at(51));
    owner.rerender(
      <PlayerView
        episode={selected}
        handoff={handoff}
        minimized
        onBack={() => {}}
        onSynthesis={() => {}}
      />,
    );
    positions.save("cap-1", 51000, 1200000, { localOnly: true });
    const props = {
      episode,
      handoff,
      onBack: () => {},
      onSynthesis: () => {},
      onPlayRequest: vi.fn(),
    };
    const view = render(<PlayerView {...props} preview />);
    const audio = view.container.querySelector("audio")!;
    const media = fakeMedia(audio);
    await flush();
    if (seek)
      fireEvent.click(screen.getByRole("button", { name: "Next line" }));
    play();
    expect(owner.media.m.paused).toBe(false);
    act(() => (expected ? owner.media.at(71) : owner.media.end()));
    await flush();
    if (!expected) {
      // The ended event pauses the outgoing element, cancelling the first tap.
      expect(props.onPlayRequest).not.toHaveBeenCalled();
      fireEvent.click(
        within(view.container).getByRole("button", { name: "Play" }),
      );
      await flush();
    }
    expect(props.onPlayRequest).toHaveBeenCalledOnce();
    expect(owner.media.m.paused).toBe(true);
    owner.unmount();
    view.rerender(<PlayerView {...props} />);
    act(() => media.metadata());
    await flush();
    expect(audio.currentTime).toBe(expected);
    const cue = view.container.querySelector('[aria-current="true"]');
    if (expected)
      expect(cue?.textContent).toContain("line " + Math.floor(expected / 10));
    else expect(cue).toBeNull();
  },
);

it("follows a playing recording while the new audio buffers", async () => {
  const view = await mountPreview();
  let elapsed = 71000;
  view.props.handoff.registerOwner(
    () => {
      view.ownerMedia.m.paused = true;
    },
    { key: "cap-1", read: () => elapsed },
  );
  let started!: () => void;
  vi.mocked(view.audio.play).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        started = resolve;
      }),
  );
  play();
  await flush();
  act(() => view.media.metadata());
  expect(view.audio.currentTime).toBe(71);
  expect(view.ownerMedia.m.paused).toBe(false);
  elapsed = 81000;
  view.media.m.paused = false;
  started();
  await flush();
  expect(view.audio.currentTime).toBe(81);
  expect(view.ownerMedia.m.paused).toBe(true);
});

it("resumes an untouched preview without seeking first", async () => {
  positions.save("cap-1", 750_000, 1_200_000, { localOnly: true });
  const { audio, media, props, rerender } = await mountPreview("daemon");
  play();
  expect(audio.play).toHaveBeenCalledOnce();
  act(() => media.metadata());
  await flush();
  expect(props.onPlayRequest).toHaveBeenCalledOnce();
  rerender(<PlayerView {...props} />);
  expect(audio.currentTime).toBe(750);
});

it("preserves the preview line position on local takeover", async () => {
  positions.save("cap-1", 51000, 1200000, { localOnly: true });
  const { audio, media, ownerMedia, props, rerender } =
    await mountPreview("daemon");
  const seek = screen.getByRole("slider", { name: "Seek" }) as HTMLInputElement;
  expect(seek.value).toBe("51000");
  expect(audio.hasAttribute("src")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Next line" }));
  expect(seek.value).toBe("61000");
  fireEvent.click(screen.getByRole("button", { name: "Previous line" }));
  expect(seek.value).toBe("51000");

  play();
  expect(audio.play).toHaveBeenCalledOnce();
  act(() => media.metadata());
  await flush();
  expect(props.onPlayRequest).toHaveBeenCalledOnce();
  expect(ownerMedia.m.paused).toBe(true);
  rerender(<PlayerView {...props} />);
  expect(audio.currentTime).toBe(51);
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
});

it("plays a Drive preview from the original tap", async () => {
  const { audio, ownerMedia, props } = await mountPreview();
  play();
  expect(ownerMedia.m.paused).toBe(false);
  await flush();
  expect(audio.getAttribute("src")).toBe("blob:episode");
  expect(audio.play).toHaveBeenCalledOnce();
  expect(props.onPlayRequest).toHaveBeenCalledOnce();
  expect(ownerMedia.m.paused).toBe(true);
});

it("starts native audio once at the preview position", async () => {
  const audio = document.createElement("audio");
  const factory = vi.fn(() => audio);
  configurePlaybackElement(factory);
  try {
    const { media, ownerMedia, props, rerender } = await mountPreview(
      "drive",
      audio,
    );
    fireEvent.change(screen.getByRole("slider", { name: "Seek" }), {
      target: { value: "51000" },
    });
    play();
    expect(factory).not.toHaveBeenCalled();
    expect(ownerMedia.m.paused).toBe(false);
    await flush();
    expect(props.onPlayRequest).toHaveBeenCalledOnce();
    expect(ownerMedia.m.paused).toBe(true);
    expect(audio.play).not.toHaveBeenCalled();
    rerender(<PlayerView {...props} />);
    expect(audio.getAttribute("src")).toBe("blob:episode");
    act(() => media.metadata());
    await flush();
    expect(audio.play).toHaveBeenCalledOnce();
    expect(audio.currentTime).toBe(51);
  } finally {
    configurePlaybackElement(null);
  }
});

it("discards late Drive audio when preparation is cancelled", async () => {
  const { audio, ownerMedia, props } = await mountPreview();
  const revoke = vi.fn();
  vi.spyOn(audioSource, "resolveAudioUrl").mockResolvedValueOnce({
    url: "blob:cancelled",
    revoke,
  });
  play();
  act(() => props.handoff.cancel());
  await flush();
  expect(revoke).toHaveBeenCalledOnce();
  expect(audio.play).not.toHaveBeenCalled();
  expect(ownerMedia.m.paused).toBe(false);
  expect(props.onPlayRequest).not.toHaveBeenCalled();
});

it("allows a retry if the browser requires a fresh gesture", async () => {
  const { audio, ownerMedia, props } = await mountPreview();
  vi.mocked(audio.play).mockRejectedValueOnce(
    new DOMException("Gesture required", "NotAllowedError"),
  );
  play();
  await flush();
  expect(screen.getByText("Tap Play to start this episode.")).toBeTruthy();
  expect(screen.getByText("hola")).toBeTruthy();
  expect(ownerMedia.m.paused).toBe(false);
  expect(props.onPlayRequest).not.toHaveBeenCalled();

  play();
  expect(audio.play).toHaveBeenCalledTimes(2);
  await flush();
  expect(props.onPlayRequest).toHaveBeenCalledOnce();
  expect(ownerMedia.m.paused).toBe(true);
});
