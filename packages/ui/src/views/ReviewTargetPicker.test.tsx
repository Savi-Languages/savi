// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ fetch: vi.fn(), save: vi.fn() }));
vi.mock("../lib/instances", () => ({
  daemonApi: {
    hasBaseUrl: true,
    baseUrl: "http://daemon",
    token: "test",
    fetchRaw: mocks.fetch,
  },
}));
vi.mock("../lib/watchReview", () => ({ watchReviewRequest: mocks.save }));
import ReviewTargetPicker from "./ReviewTargetPicker";
const item: any = {
  id: "parent",
  lang: "ja",
  focus: "ありもしない",
  lineText: "検察官は ありもしない制約を 義務付けられる",
};
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it(
  "selects multiple unknown words and saves independent targets in the same " +
    "episode",
  async () => {
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        tokens: [
          { text: "検察官", lemma: "検察官" },
          { text: "制約", lemma: "制約" },
          { text: "義務付けられる", lemma: "義務付ける" },
        ],
      }),
    });
    mocks.save.mockResolvedValue({ items: [{ id: "a" }, { id: "b" }] });
    const added = vi.fn();
    render(<ReviewTargetPicker item={item} onAdded={added} />);
    expect(
      screen
        .getByRole("button", { name: "Other words I don’t know" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(screen.getByText("Expand")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Other words I don’t know" }),
    );
    expect(screen.getByText("Collapse")).toBeTruthy();
    expect(screen.getByText(/sentence and audio/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("checkbox", { name: "検察官" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "義務付けられる" }));
    fireEvent.click(screen.getByRole("button", { name: "Save 2 targets" }));
    await screen.findByRole("status");
    expect(mocks.save).toHaveBeenCalledWith("/parent/targets", "POST", {
      targets: [
        { quote: "検察官", focus: "検察官" },
        { quote: "義務付けられる", focus: "義務付ける" },
      ],
    });
    expect(added).toHaveBeenCalledWith([{ id: "a" }, { id: "b" }]);
  },
);
it.each(["timed", "untimed"])(
  "accepts an exact phrase from a %s line when suggestions are unavailable",
  async (textTiming) => {
    mocks.fetch.mockRejectedValue(Error("offline"));
    mocks.save.mockRejectedValue(Error("retry"));
    render(
      <ReviewTargetPicker item={{ ...item, textTiming }} onAdded={() => {}} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Other words I don’t know" }),
    );
    const status = await screen.findByRole("status");
    expect(status.textContent).toBe(
      "Word suggestions are unavailable. Enter a phrase from this line.",
    );
    const input = screen.getByRole("textbox", {
      name: "Another word or expression",
    });
    const select = screen.getByRole("button", { name: "Select expression" });
    expect(input.getAttribute("placeholder")).toBe(
      "Copy a phrase from this line",
    );
    fireEvent.change(input, { target: { value: "別の言葉" } });
    fireEvent.click(select);
    expect(screen.getByRole("alert").textContent).toBe(
      "Use the exact word or phrase from this line.",
    );
    fireEvent.change(input, { target: { value: "ありもしない制約" } });
    fireEvent.click(select);
    fireEvent.click(screen.getByRole("button", { name: "Save 1 target" }));
    await screen.findByRole("alert");
    expect(
      screen
        .getByRole("checkbox", { name: "ありもしない制約" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  },
);

it("escapes reserved card ID characters for untimed targets", async () => {
  mocks.fetch.mockResolvedValue({
    ok: true,
    json: async () => ({ tokens: [{ text: "制約", lemma: "制約" }] }),
  });
  mocks.save.mockResolvedValue({ items: [] });
  render(
    <ReviewTargetPicker
      item={{ ...item, id: "spotify:track/id?#%", textTiming: "untimed" }}
      onAdded={() => {}}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Other words I don’t know" }),
  );
  fireEvent.click(await screen.findByRole("checkbox", { name: "制約" }));
  fireEvent.click(screen.getByRole("button", { name: "Save 1 target" }));
  await screen.findByRole("status");
  expect(mocks.save).toHaveBeenCalledWith(
    "/spotify%3Atrack%2Fid%3F%23%25/targets",
    "POST",
    { targets: [{ quote: "制約", focus: "制約" }] },
  );
});

it("describes untimed targets as sentence review", async () => {
  mocks.fetch.mockResolvedValue({ ok: true, json: async () => ({}) });
  render(
    <ReviewTargetPicker
      item={{ ...item, textTiming: "untimed" }}
      onAdded={() => {}}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Other words I don’t know" }),
  );
  expect(
    await screen.findByText(/separate review with this sentence/),
  ).toBeTruthy();
  expect(screen.queryByText(/sentence and audio/)).toBeNull();
});
