// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CoverageBands from "./CoverageBands";
import type { BandCoverage, DistributionResponse } from "../lib/types";

const mocks = vi.hoisted(() => ({
  today: 0,
  distribution: vi.fn(),
}));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("../lib/instances", () => ({
  api: { wordsDistribution: mocks.distribution },
}));
vi.mock("../lib/useLocalDay", () => ({
  useLocalDay: () => ({
    start: mocks.today,
    timeZone: "America/Los_Angeles",
  }),
}));
vi.mock("recharts", () => ({
  ResponsiveContainer: () => null,
  Bar: () => null,
  BarChart: () => null,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
}));

const band: BandCoverage = {
  band: 1,
  startRank: 0,
  endRank: 1000,
  label: "1–1000",
  total: 700,
  known: 10,
  wordBox: 2,
  new: 1,
  untracked: 687,
};

beforeEach(() => {
  mocks.today = Date.parse("2026-03-10T07:00:00Z");
  mocks.distribution.mockReset();
  mocks.distribution.mockImplementation(
    async (_lang: string, starts: number[]): Promise<DistributionResponse> => ({
      bands: [band],
      offList: { ...band, known: 0, wordBox: 0, new: 0 },
      supersenses: [],
      summary: {
        known: 1234,
        wordBox: 20,
        new: 100,
        tracked: 1354,
        gains: starts.slice(0, 2).map((fromMs, i) => ({
          fromMs,
          known: i * 22,
          wordBox: 0,
          new: 0,
        })),
      },
    }),
  );
});
afterEach(cleanup);

it.each([
  ["2026-03-10T07:00:00Z", "2026-03-04T08:00:00Z"],
  ["2026-11-03T08:00:00Z", "2026-10-28T07:00:00Z"],
])("counts seven local days through %s", async (today, weekStart) => {
  mocks.today = Date.parse(today);
  render(<CoverageBands />);
  await screen.findByText("+22");
  const [, cutoffs] = mocks.distribution.mock.calls[0];
  expect(cutoffs.slice(0, 2)).toEqual([mocks.today, Date.parse(weekStart)]);
  expect(screen.getByText((1234).toLocaleString())).toBeTruthy();
  expect(screen.getAllByText("0")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Today" }));
  expect(screen.getByText("No new words today.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "30 days" }));
  expect(screen.getByText("No data for this period.")).toBeTruthy();
});

it("keeps the chosen reporting period on a new local day", async () => {
  const view = render(<CoverageBands />);
  fireEvent.click(await screen.findByRole("button", { name: "Today" }));
  mocks.today = Date.parse("2026-03-11T07:00:00Z");
  view.rerender(<CoverageBands />);
  await screen.findByText("No new words today.");
  expect(
    screen.getByRole("button", { name: "Today" }).getAttribute("aria-pressed"),
  ).toBe("true");
  expect(mocks.distribution.mock.lastCall?.[1][0]).toBe(mocks.today);
});

it("shows each metric for the same one-based rank interval", async () => {
  render(<CoverageBands />);
  fireEvent.click(await screen.findByRole("button", { name: "Show table" }));
  const table = within(screen.getByRole("table"));
  const category = screen.getByRole("combobox", { name: "Category" });
  const range = "1–" + (1000).toLocaleString();
  expect(table.getByRole("rowheader", { name: range })).toBeTruthy();
  for (const [key, label, count] of [
    ["known", "known", "10"],
    ["learning", "learning", "2"],
    ["seen", "seen once", "1"],
    ["untracked", "not met yet", "687"],
  ]) {
    fireEvent.change(category, { target: { value: key } });
    expect(table.getByRole("columnheader", { name: label })).toBeTruthy();
    expect(table.getByRole("cell", { name: count })).toBeTruthy();
  }
  fireEvent.click(screen.getByRole("button", { name: "Show chart" }));
  expect(screen.queryByRole("table")).toBeNull();
});
