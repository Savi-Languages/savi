// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import EpisodeFind from "./EpisodeFind";
import { ReadingRepository } from "../lib/readingRepository";
import { ReadingStudyCache } from "../lib/readingStudyCache";

it("limits saved kana to unambiguous words in the active profile", async () => {
  const lookup = vi
    .spyOn(ReadingStudyCache.prototype, "dictionaryReadings")
    .mockResolvedValueOnce(
      new Map([
        ["鉛筆", ["えんぴつ"]],
        ["雨", ["あめ", "あま"]],
      ]),
    )
    .mockResolvedValue(new Map());
  const props = {
    close: vi.fn(),
    seek: vi.fn(),
    annotations: new Map(),
    lines: [
      {
        index: 7,
        text: "赤い鉛筆。",
        startMs: 0,
        endMs: 1000,
        sourceStartMs: 2000,
      },
      {
        index: 9,
        text: "雨。",
        startMs: 1000,
        endMs: 2000,
        sourceStartMs: 3000,
      },
    ],
  };
  const first = new ReadingRepository("learner-a");
  const view = render(<EpisodeFind {...props} repository={first} lang="ja" />);
  try {
    const input = view.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "エンピツ" } });
    await view.findByRole("button", { name: /Reading.*鉛筆/ });
    const partial = [
      { text: "赤い", reading: "あかい" },
      { text: "鉛筆" },
      { text: "。" },
    ];
    view.rerender(
      <EpisodeFind
        {...props}
        annotations={new Map([[7, partial]])}
        repository={first}
        lang="ja"
      />,
    );
    expect(view.getByRole("status").textContent).toBe("1 line");
    fireEvent.change(input, { target: { value: "あかいえんぴつ" } });
    expect(view.getByRole("status").textContent).toBe("1 line");
    fireEvent.change(input, { target: { value: "あま" } });
    expect(view.getByRole("status").textContent).toBe("No matches");
    fireEvent.change(input, { target: { value: "えんぴつ" } });
    view.rerender(<EpisodeFind {...props} repository={first} lang="zh" />);
    expect(view.getByRole("status").textContent).toBe("No matches");
    const next = new ReadingRepository("learner-b");
    view.rerender(<EpisodeFind {...props} repository={next} lang="ja" />);
    expect(view.getByRole("status").textContent).toBe("No matches");
    expect(lookup).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    lookup.mockRestore();
  }
});

it(
  "searches readings across tokens, " + "filters by line id and seeks by time",
  () => {
    const seek = vi.fn();
    const view = render(
      <EpisodeFind
        repository={new ReadingRepository("learner-a")}
        close={() => {}}
        seek={seek}
        lang="ja"
        lines={[
          {
            index: 8,
            text: "雨の日",
            startMs: 4200,
            endMs: 6200,
            sourceStartMs: 12000,
          },
          {
            index: 19,
            text: "あめ",
            startMs: 9000,
            endMs: 9400,
            sourceStartMs: 19000,
          },
        ]}
        annotations={
          new Map([
            [
              8,
              [
                { text: "雨", reading: "あめ" },
                { text: "の" },
                { text: "日", reading: "ひ" },
              ],
            ],
          ])
        }
        flags={new Set([8])}
        current={8}
      />,
    );
    const input = view.getByRole("searchbox");
    fireEvent.change(input, { target: { value: " ｱﾒ " } });
    expect(view.getByRole("status").textContent).toBe("2 lines");
    fireEvent.click(view.getByRole("button", { name: "Flagged" }));
    expect(view.getByRole("status").textContent).toBe("1 line");
    fireEvent.change(input, { target: { value: "あめのひ" } });
    const hit = view.getByRole("button", { name: /雨の日/ });
    expect(hit.getAttribute("aria-current")).toBe("true");
    fireEvent.click(hit);
    expect(seek).toHaveBeenCalledWith(4200);
    view.unmount();
  },
);
