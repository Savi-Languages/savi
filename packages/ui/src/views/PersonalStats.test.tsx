// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  render,
  act,
} from "@testing-library/react";
import { afterEach, vi, expect, it } from "vitest";
import PersonalStats from "./PersonalStats";
const client = vi.hoisted(() => ({
  baseUrl: "test",
  token: "dev:a",
  getJson: vi.fn(),
}));
vi.mock("../lib/instances", () => ({ api: client }));
const day = {
  lang: "ja",
  fromMs: 0,
  toMs: 82800000,
  measuredMs: 90000,
  known: null,
  saved: 2,
  due: 1,
};
afterEach(() => {
  cleanup();
  client.token = "dev:a";
  client.getJson.mockReset();
});
const view = (lang = "ja") => (
  <PersonalStats lang={lang} from={0} to={day.toMs} />
);
it("includes exact day bounds, distinguishes unsupported words and retries", async () => {
  client.getJson.mockRejectedValueOnce(Error()).mockResolvedValueOnce(day);
  render(view());
  fireEvent.click(screen.getByText(/Personal stats/));
  await screen.findByText("Stats unavailable");
  fireEvent.click(screen.getByText("Refresh stats"));
  await screen.findByText("Known words · Unavailable");
  expect(client.getJson.mock.calls[0][0]).toContain(
    "lang=ja&fromMs=0&toMs=82800000",
  );
  expect(screen.getByText("Measured today · 2 min")).toBeTruthy();
  expect(screen.getByText("Episode cards due · 1")).toBeTruthy();
});
it("never shows a previous account or language after a late reply", async () => {
  let resolve!: (v: typeof day) => void;
  client.getJson
    .mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    )
    .mockResolvedValue({ ...day, lang: "es", saved: 3 });
  const { rerender } = render(view());
  fireEvent.click(screen.getByText(/Personal stats/));
  client.token = "dev:b";
  rerender(view("es"));
  await screen.findByText("Saved · 3");
  await act(async () => resolve(day));
  expect(screen.queryByText("Saved · 2")).toBeNull();
  expect(screen.getByText("Saved · 3")).toBeTruthy();
});
