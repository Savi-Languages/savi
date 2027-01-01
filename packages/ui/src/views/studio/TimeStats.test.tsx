// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { TimeStats } from "./TimeStats";

afterEach(cleanup);
const data = {
  language: "Japanese",
  total: "1m",
  average: "<1 min / day",
  streak: "2 days",
  day: 2,
  days: [
    { label: "Mon", amount: [0, 0, 0, 0], height: 0 },
    { label: "Tue", amount: [1, 0, 1, 0], height: 100 },
    { label: "Wed", amount: [0.02, 0, 0.02, 0], height: 2 },
  ],
};
it("keeps zero and whole-minute days distinct", () => {
  render(<TimeStats data={{ ...data, day: 1 }} secondary="Watching" />);
  expect(screen.getByRole("button", { name: "Mon 0 minutes" })).toBeTruthy();
  expect(screen.getAllByText("1 min")).toHaveLength(2);
});
it("shows short study on the chart and the daily table", () => {
  const view = render(<TimeStats data={data} secondary="Watching" />);
  expect(
    screen.getByRole("button", {
      name: "Wed less than 1 minute",
      pressed: true,
    }),
  ).toBeTruthy();
  expect(screen.getAllByText("<1 min")).toHaveLength(2);
  expect(screen.getAllByText("0 min")).toHaveLength(2);
  view.rerender(<TimeStats data={data} secondary="Watching" table />);
  const rows = within(screen.getByRole("table")).getAllByRole("row");
  expect(rows.slice(1).map((r) => r.lastElementChild?.textContent)).toEqual([
    "0",
    "1",
    "<1",
  ]);
});
