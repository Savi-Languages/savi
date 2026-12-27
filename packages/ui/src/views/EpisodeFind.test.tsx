// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import EpisodeFind from "./EpisodeFind";

it(
  "searches readings across tokens, " + "filters by line id and seeks by time",
  () => {
    const seek = vi.fn();
    const view = render(
      <EpisodeFind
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
