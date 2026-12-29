// @vitest-environment jsdom
import { mount, mocks, episode, study } from "./WordStudyDialog.testFixtures";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import WordStudyDialog from "./WordStudyDialog";

it(
  "offers the same dictionary, save, learn, known, and sentence playback " +
    "actions for an episode",
  async () => {
    const props = mount();
    await screen.findByText("rain");
    fireEvent.click(screen.getByText("Save word"));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({
          episodeId: episode.id,
          lineStartMs: 2000,
          lineEndMs: 5000,
          focus: "雨",
        }),
        false,
      ),
    );
    await waitFor(() =>
      expect(screen.getByText("Learn this word").hasAttribute("disabled")).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByText("Learn this word"));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ episodeId: episode.id }),
        true,
      ),
    );
    await waitFor(() =>
      expect(
        screen.getByLabelText("Play sentence").hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(screen.getByLabelText("Play sentence"));
    await waitFor(() =>
      expect(props.playClip).toHaveBeenCalledWith(2000, 5000),
    );
    expect(screen.queryByText("Play word")).toBeNull();
    await waitFor(() =>
      expect(screen.getByText("Mark as known").hasAttribute("disabled")).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByText("Mark as known"));
    await waitFor(() => expect(props.onMarkedKnown).toHaveBeenCalledWith("雨"));
    expect(mocks.known).toHaveBeenCalledWith(
      expect.objectContaining({ episodeId: episode.id }),
    );
  },
);
it(
  "uses original episode audio and real identity for Anki, without opening " +
    "a fictional book",
  async () => {
    const props = mount();
    await screen.findByText("rain");
    fireEvent.click(screen.getByText("Create Anki deck file"));
    await waitFor(() =>
      expect(mocks.export).toHaveBeenCalledWith(
        expect.objectContaining({
          item: expect.objectContaining({ episodeId: episode.id }),
          audioBase64: "audio-base64",
          sourceTitle: "Episode 2",
        }),
      ),
    );
    expect(props.loadAudio).toHaveBeenCalledOnce();
    expect(mocks.clip).toHaveBeenCalledWith(expect.any(Blob), 2000, 5000);
  },
);
it("exports the timed word when the player arrives after opening", async () => {
  const selection = {
    index: study.index,
    token: { ...study.token, startMs: 2000, endMs: 3000 },
  };
  const { view, ...props } = mount(false, undefined, {
    playClip: undefined,
    selection,
  });
  const preferences = { ...props.preferences, cardType: "word" as const };
  const renderDialog = (playClip: typeof props.playClip | undefined) =>
    view.rerender(
      <WordStudyDialog
        {...props}
        playClip={playClip}
        selection={selection}
        preferences={preferences}
      />,
    );
  renderDialog(undefined);
  await screen.findByText("rain");
  fireEvent.click(screen.getByText("Export to Anki"));
  const audio = screen.getByLabelText<HTMLInputElement>(
    "Original word audio on the back",
  );
  expect(audio.disabled).toBe(true);
  expect(audio.checked).toBe(false);

  renderDialog(props.playClip);
  expect(audio.disabled).toBe(false);
  expect(audio.checked).toBe(true);
  fireEvent.click(screen.getByText("Create Anki deck file"));
  await waitFor(() =>
    expect(mocks.export).toHaveBeenCalledWith(
      expect.objectContaining({ audioBase64: "audio-base64" }),
    ),
  );
  expect(mocks.clip).toHaveBeenCalledExactlyOnceWith(
    expect.any(Blob),
    2000,
    3000,
  );
});
const audioSources = ["player", "timing"] as const;

function withoutAudioSource(source: (typeof audioSources)[number]) {
  if (source === "player") return { playClip: undefined };
  return {
    sentence: {
      ...study.doc.sentences[0],
      startMs: undefined,
      endMs: undefined,
    },
  };
}

it.each(audioSources)(
  "exports text only if %s becomes unavailable before export",
  async (source) => {
    const { view, ...props } = mount();
    await screen.findByText("rain");
    fireEvent.click(screen.getByText("Export to Anki"));
    const audio = screen.getByLabelText<HTMLInputElement>(
      "Original sentence audio on the back",
    );
    expect(audio.checked).toBe(true);

    view.rerender(
      <WordStudyDialog {...props} {...withoutAudioSource(source)} />,
    );
    expect(audio.disabled).toBe(true);
    expect(audio.checked).toBe(false);
    fireEvent.click(screen.getByText("Create Anki deck file"));
    await waitFor(() =>
      expect(mocks.export).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ audioBase64: undefined }),
      ),
    );
    expect(props.loadAudio).not.toHaveBeenCalled();
    expect(mocks.clip).not.toHaveBeenCalled();
  },
);
it.each(audioSources)(
  "keeps audio disabled by choice when %s returns",
  async (source) => {
    const { view, ...props } = mount();
    await screen.findByText("rain");
    fireEvent.click(screen.getByText("Export to Anki"));
    const audio = screen.getByLabelText<HTMLInputElement>(
      "Original sentence audio on the back",
    );
    fireEvent.click(audio);
    expect(audio.checked).toBe(false);

    view.rerender(
      <WordStudyDialog {...props} {...withoutAudioSource(source)} />,
    );
    expect(audio.disabled).toBe(true);

    view.rerender(<WordStudyDialog {...props} />);
    expect(audio.disabled).toBe(false);
    expect(audio.checked).toBe(false);
    fireEvent.click(screen.getByText("Create Anki deck file"));
    await waitFor(() =>
      expect(mocks.export).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ audioBase64: undefined }),
      ),
    );
    expect(props.loadAudio).not.toHaveBeenCalled();
    expect(mocks.clip).not.toHaveBeenCalled();
  },
);
