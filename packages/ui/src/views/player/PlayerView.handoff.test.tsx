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
import { PlaybackHandoff } from "../../lib/playbackHandoff";
import { positions } from "../../lib/instances";
import { act, fireEvent, render, screen } from "@testing-library/react";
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

async function mountPreview(source: LibraryEpisode["source"] = "drive") {
  playerMocks.state.lineCount = 12;
  const handoff = new PlaybackHandoff();
  const owner = document.createElement("audio");
  const ownerMedia = fakeMedia(owner);
  ownerMedia.m.paused = false;
  handoff.registerOwner(() => owner.pause());
  const props = {
    episode: { ...episode, source },
    onBack: () => {},
    onSynthesis: () => {},
    onPlayRequest: vi.fn(),
    handoff,
  };
  const view = render(<PlayerView {...props} preview />);
  const audio = view.container.querySelector("audio")!;
  const media = fakeMedia(audio);
  await flush();
  return { ...view, audio, media, ownerMedia, props };
}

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

it("waits for a fresh gesture after Drive audio becomes ready", async () => {
  const { audio, ownerMedia, props } = await mountPreview();
  play();
  await flush();
  expect(screen.getByText("Audio is ready. Tap Play to listen.")).toBeTruthy();
  expect(audio.play).not.toHaveBeenCalled();
  expect(ownerMedia.m.paused).toBe(false);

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
