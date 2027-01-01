// @vitest-environment jsdom
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { findActiveLineIndex } from "../lib/sidecarSync";
import {
  caption,
  ListeningCaptions,
  CaptionOptions,
  useCaptionMode,
} from "./ListeningCaptions";
import type { AnnotatedToken } from "../lib/types";
const line = {
  index: 1,
  text: "雨、雪",
  startMs: 1000,
  endMs: 2000,
  sourceStartMs: 0,
};
const tokens: AnnotatedToken[] = [
  { text: "雨", lemma: "雨", bucket: "known" },
  { text: "、" },
  { text: "雪", lemma: "雪", bucket: "new" },
];
afterEach(() => {
  cleanup();
  localStorage.clear();
});
it("uses media time across pauses, speed changes and seeks", () => {
  expect(caption("later", line, 1300)).toBe("");
  expect(caption("later", line, 1300)).toBe("");
  expect(caption("later", line, 1600)).toBe(line.text);
  expect(caption("later", line, 1200)).toBe("");
  expect(caption("fade", line, 1250, tokens)).toBe(line.text);
  expect(caption("fade", line, 1900, tokens)).toBe("…、雪");
});
it("requires matching annotation and defaults to complete captions", () => {
  expect(caption("full", line, 1300, tokens)).toBe(line.text);
  expect(caption("hints", line, 1300, tokens)).toBe("…、雪");
  expect(caption("hints", line, 1300, [...tokens].reverse())).toBe(line.text);
  expect(caption("hints", line, 1300)).toBe(line.text);
  expect(
    caption("hints", line, 1300, [
      tokens[0],
      tokens[1],
      { text: "雪", lemma: "雪" },
    ]),
  ).toBe(line.text);
});
it.each(["hints", "fade"] as const)(
  "%s leaves non-vocabulary tokens visible without requiring their evidence",
  (mode) => {
    const cue = { ...line, text: "来ました" };
    const words: AnnotatedToken[] = [
      { text: "来", lemma: "来る", status: "known" },
      { text: "まし", lemma: "ます", reportable: false, status: "no_evidence" },
      { text: "た", lemma: "た", reportable: false, bucket: "known" },
    ];
    expect(caption(mode, cue, 1900, words)).toBe("…ました");
    expect(
      caption(mode, cue, 1900, [
        words[0],
        { ...words[1], reportable: true },
        words[2],
      ]),
    ).toBe(cue.text);
  },
);
it("preserves the current line when timing cannot be evaluated", () => {
  expect(caption("hints", line, NaN, tokens)).toBe(line.text);
  expect(caption("later", { ...line, endMs: Infinity }, 1100)).toBe(line.text);
  expect(caption("fade", { ...line, endMs: 0 }, 1100, tokens)).toBe(line.text);
});
it("hides known words in order and restores them after a seek", () => {
  const all = tokens.map((token) => ({ ...token, bucket: "known" as const }));
  expect(caption("fade", line, 1399, all)).toBe(line.text);
  expect(caption("fade", line, 1400, all)).toBe("…、雪");
  expect(caption("fade", line, 1800, all)).toBe("…、…");
  expect(caption("fade", line, 2000, all)).toBe(line.text);
  expect(caption("fade", line, 1150, all)).toBe(line.text);
});
it("bounds the delay to the cue on pause, seek and replay", () => {
  const longer = { ...line, endMs: 6000 };
  const show = (now: number) =>
    caption("later", longer, now, undefined, "2000");
  expect([show(2999), show(2999), show(3000), show(1050)]).toEqual([
    "",
    "",
    line.text,
    "",
  ]);
  expect(caption("later", line, 1599, undefined, "2000")).toBe("");
  expect(caption("later", line, 1600, undefined, "2000")).toBe(line.text);
  const middle = { ...line, endMs: 3000 };
  expect(caption("later", middle, 2499, undefined, "2000")).toBe("");
  expect(caption("later", middle, 2500, undefined, "2000")).toBe(line.text);
  expect(caption("later", longer, 2000, undefined, "1000")).toBe(line.text);
  expect(caption("full", longer, 1000, undefined, "2000")).toBe(line.text);
});

it("lets each learner time the reveal and keeps Full as an override", () => {
  function View({ scope, now }: { scope: string; now: number }) {
    const control = useCaptionMode(scope);
    return (
      <>
        <CaptionOptions control={control} />
        <ListeningCaptions
          control={control}
          lang="ja"
          line={line}
          now={now}
          read={vi.fn()}
        />
      </>
    );
  }
  const button = (name: string) => screen.getByRole("button", { name });
  const first = render(<View scope="a-ja" now={1500} />);
  fireEvent.click(button("Delayed"));
  expect(screen.queryByText(line.text)).toBeNull();
  fireEvent.click(button("0.5 s"));
  expect(screen.getByText(line.text)).toBeTruthy();
  first.rerender(<View scope="a-ja" now={1499} />);
  expect(screen.queryByText(line.text)).toBeNull();
  first.unmount();
  const next = render(<View scope="a-ja" now={1500} />);
  expect(button("0.5 s").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText(line.text)).toBeTruthy();
  next.rerender(<View scope="b-ja" now={1100} />);
  expect(button("Full").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(button("Delayed"));
  expect(button("By line").getAttribute("aria-pressed")).toBe("true");
  next.rerender(<View scope="a-ja" now={1100} />);
  expect(button("0.5 s").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(button("Full"));
  expect(screen.getByText(line.text)).toBeTruthy();
  expect(screen.queryByText("0.5 s")).toBeNull();
  next.unmount();
  render(<View scope="a-ja" now={1100} />);
  expect(screen.getByText(line.text)).toBeTruthy();
  expect(button("Full").getAttribute("aria-pressed")).toBe("true");
});

it("resets both languages when overlapping cues change or rewind", () => {
  const cues = [
    line,
    { ...line, index: 2, text: "風", startMs: 1500, endMs: 2500 },
  ];
  function View({ now }: { now: number }) {
    const active = findActiveLineIndex(cues, now);
    return (
      <ListeningCaptions
        control={useCaptionMode("a")}
        lang="ja"
        line={cues[active]}
        now={now}
        translation={active === 0 ? "rain and snow" : "wind"}
        read={vi.fn()}
      />
    );
  }
  localStorage.setItem("soak.captions.v1.a", "later");
  const view = render(<View now={1450} />);
  fireEvent.click(screen.getByText("Reveal line"));
  expect(screen.getByText(/rain and snow/)).toBeTruthy();
  for (const now of [1500, 1600, 2099]) {
    view.rerender(<View now={now} />);
    expect(screen.queryByText(/雨|風|rain and snow|wind/)).toBeNull();
  }
  view.rerender(<View now={2100} />);
  expect(screen.getByText("風")).toBeTruthy();
  expect(screen.getByText(/wind/)).toBeTruthy();
  view.rerender(<View now={1450} />);
  expect(screen.queryByText(/雨|風|rain and snow|wind/)).toBeNull();
  expect(screen.getByText("Reveal line")).toBeTruthy();
});

it("keeps a manual reveal with its learner even in the same mode", () => {
  function View({ user }: { user: string }) {
    const control = useCaptionMode(user);
    return (
      <>
        <CaptionOptions control={control} />
        <ListeningCaptions
          control={control}
          lang="ja"
          line={line}
          now={1100}
          translation="rain"
          read={vi.fn()}
        />
      </>
    );
  }
  localStorage.setItem("soak.captions.v1.b", "later");
  const { rerender } = render(<View user="a" />);
  fireEvent.click(screen.getByText("Delayed"));
  fireEvent.click(screen.getByText("Reveal line"));
  expect(screen.getByText(/rain/)).toBeTruthy();
  rerender(<View user="b" />);
  expect(screen.queryByText(/rain/)).toBeNull();
  expect(screen.getByText(/0 manual reveals/)).toBeTruthy();
  expect(screen.getByText("Reveal line")).toBeTruthy();
});
it("reveals only one cue and keeps its translation hidden until then", () => {
  const read = vi.fn();
  function View({ id = 1, user = "a" }: { id?: number; user?: string }) {
    const control = useCaptionMode(user);
    return (
      <>
        <CaptionOptions control={control} />
        <ListeningCaptions
          key={id}
          control={control}
          lang="ja"
          line={line}
          now={1100}
          translation="rain"
          read={read}
        />
      </>
    );
  }
  const { rerender } = render(<View />);
  fireEvent.click(screen.getByText("Delayed"));
  expect(screen.queryByText(/rain/)).toBeNull();
  screen.getByText("Reveal line").focus();
  fireEvent.click(screen.getByText("Reveal line"));
  expect(screen.getByText(/rain/)).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByText(line.text));
  expect(screen.getByText(/1 manual reveal\b/)).toBeTruthy();
  rerender(<View id={2} />);
  expect(screen.queryByText(/rain/)).toBeNull();
  fireEvent.click(screen.getByText("Open transcript"));
  expect(read).toHaveBeenCalledOnce();
  rerender(<View user="b" />);
  expect(screen.getByText("Full").getAttribute("aria-pressed")).toBe("true");
});
