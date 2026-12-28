// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SubtitleDecisions from "./SubtitleDecisions";
const request = vi.hoisted(() => vi.fn());
vi.mock("../lib/watchReview", async (original) => ({
  ...(await original<typeof import("../lib/watchReview")>()),
  watchReviewRequest: request,
}));
afterEach(() => {
  cleanup();
  request.mockReset();
});
const item = {
  id: "one",
  lang: "ja",
  kind: "hover",
  state: "candidate",
  lineText: "雨が降った。",
  focus: "雨が降る",
  meaning: "to rain",
  lineStartMs: 1200,
};
async function open() {
  request.mockImplementation(async (path: string) =>
    path
      ? {}
      : {
          items: [item],
          aiDecisions: [
            {
              ...item,
              status: "saved",
              pick: {
                focus: item.focus,
                quote: "雨が降った",
                targetLemmas: ["雨", "降る"],
              },
              evidence: ["雨", "降る", "別"].map((lemma) => ({
                lemma,
                status: "status-" + lemma,
                priorExposureDays: 1,
                reviews: 2,
              })),
            },
          ],
        },
  );
  const view = render(
    <SubtitleDecisions lang="ja" close={vi.fn()} hoverLimit={3} />,
  );
  fireEvent.click(await screen.findByText("Why this word?"));
  return view;
}
it("shows evidence for the full pick and marks the attested quote", async () => {
  await open();
  expect(screen.queryByText("status-降る")).toBeTruthy();
  expect(screen.queryByText("status-雨")).toBeTruthy();
  expect(screen.queryByText("status-別")).toBeNull();
  expect(document.querySelector("mark")?.textContent).toBe("雨が降った");
});
it("closes stale evidence and actions on language changes", async () => {
  const { rerender } = await open();
  rerender(<SubtitleDecisions lang="es" close={vi.fn()} hoverLimit={3} />);
  await screen.findByText("No matching subtitle decisions.");
  expect(screen.queryByText("Learning evidence") === null).toBe(true);
  expect(screen.queryByText("Accept")).toBeNull();
  expect(request.mock.calls.some((c) => c[1] === "PUT")).toBe(false);
});
