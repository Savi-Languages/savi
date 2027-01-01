// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { ZERO_BY_KIND, type LocalDay } from "../lib/localDays";
import StreakCalendar from "./StreakCalendar";

afterEach(cleanup);

function sample(): LocalDay[] {
  return Array.from({ length: 90 }, (_, i) => {
    const k = { ...ZERO_BY_KIND };
    if (i === 0) k.listenMs = 1200;
    if (i === 87 || i === 88) {
      k.listenMs = 60000;
      k.relistenMs = 120000;
      k.ambientMs = 60000;
      k.watchMs = 60000;
      k.flashcardMs = 120000;
      k.chatMs = 60000;
    }
    return {
      day: new Date(Date.UTC(2026, 9, 5 + i)).toISOString().slice(0, 10),
      byKind: k,
      totalMs: Object.values(k).reduce((a, b) => a + b, 0),
    };
  });
}
function open() {
  const view = render(
    <StreakCalendar days={sample()} streak={0} close={vi.fn()} />,
  );
  return within(view.container);
}
function button(name: string) {
  return screen.getByRole("button", { name });
}

it("keeps the existing current and best run controls and active totals", () => {
  const ui = open();
  expect(ui.getByText("Best in 90 days")).toBeTruthy();
  expect(ui.getByText("2 days")).toBeTruthy();
  expect(ui.getByText("Rest day · No measured activity")).toBeTruthy();
  fireEvent.click(ui.getAllByRole("button", { name: /Active, 8 min/ })[0]);
  expect(ui.getByText("Active day")).toBeTruthy();
  expect(ui.getByText("4 min")).toBeTruthy();
  expect(ui.getByText("2 min")).toBeTruthy();
});

it("lists every date with the grid's status and measured time", () => {
  open();
  fireEvent.click(button("Show date list"));
  const list = screen.getByRole("list", { name: "Last 90 days" });
  const entries = within(list).getAllByRole("button");
  expect(entries).toHaveLength(90);
  expect(entries[0].getAttribute("aria-current")).toBe("date");
  expect(entries[0].textContent).toContain("Rest day");
  expect(entries[0].textContent).toContain("2027");
  expect(entries[1].textContent).toContain("Listening 4 min");
  expect(entries[1].textContent).toContain("Review 2 min");
  expect(entries[1].textContent).toContain("Watching 1 min");
  expect(entries[1].textContent).toContain("Chat 1 min");
  expect(entries[89].textContent).toContain("2026");
  expect(entries[89].textContent).toContain("Active, <1 min");
  fireEvent.click(entries[89]);
  const first = screen.getByRole("button", { pressed: true });
  expect(first.getAttribute("aria-label")).toMatch(/Active, <1 min/);
  expect(first).toBe(document.activeElement);
  expect(button("Earlier dates").hasAttribute("disabled")).toBe(true);
});

it("moves by day and week across pages and stays inside the 90 days", () => {
  open();
  const selected = () => screen.getByRole("button", { pressed: true });
  const move = (key: string) => {
    fireEvent.keyDown(selected(), { key });
    expect(selected()).toBe(document.activeElement);
  };
  selected().focus();
  move("ArrowLeft");
  expect(screen.getByText("Active day")).toBeTruthy();
  for (let n = 0; n < 4; n++) move("ArrowUp");
  expect(screen.queryByRole("button", { current: "date" })).toBeNull();
  move("ArrowDown");
  expect(screen.getByRole("button", { current: "date" })).toBeTruthy();
  move("Home");
  expect(button("Earlier dates").hasAttribute("disabled")).toBe(true);
  const first = selected();
  move("ArrowLeft");
  expect(selected()).toBe(first);
  move("End");
  expect(selected().getAttribute("aria-current")).toBe("date");
  move("ArrowRight");
  expect(selected().getAttribute("aria-current")).toBe("date");
});

it("marks only queued dates and preserves synced totals", () => {
  const days = sample();
  render(
    <StreakCalendar
      days={days}
      streak={0}
      close={vi.fn()}
      pendingDays={new Set(days.slice(-2).map((d) => d.day))}
    />,
  );
  expect(screen.getByText("Sync pending")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /Sync pending/ })).toHaveLength(
    2,
  );
  expect(screen.getAllByRole("button", { name: /Rest day/ })).toHaveLength(25);
  expect(screen.getByText("2 days")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: /Active, 8 min.*Sync pending/ }),
  );
  expect(screen.getByText("Active day · Sync pending")).toBeTruthy();
  expect(screen.getByText("4 min")).toBeTruthy();
  fireEvent.click(button("Show date list"));
  expect(screen.getAllByText(/Sync pending/)).toHaveLength(2);
});

it("does not infer a rest day if local storage is unavailable", () => {
  const retry = vi.fn();
  render(
    <StreakCalendar
      days={sample()}
      streak={0}
      close={vi.fn()}
      queueUnavailable
      retry={retry}
    />,
  );
  expect(screen.getByText("Sync status unavailable")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Rest day/ })).toBeNull();
  fireEvent.click(button("Retry history"));
  expect(retry).toHaveBeenCalledTimes(1);
});

it("shows Reader encounters separately on timed and untimed dates", () => {
  const days = sample();
  const reading = new Map([
    [days[89].day, 4],
    [days[88].day, 1],
  ]);
  render(
    <StreakCalendar days={days} streak={0} reading={reading} close={vi.fn()} />,
  );
  expect(screen.getByText("4 word encounters")).toBeTruthy();
  expect(screen.getByText("Reading · No measured time")).toBeTruthy();
  expect(screen.getByText("2 days")).toBeTruthy();
  expect(screen.getByText("0 days")).toBeTruthy();
  const current = screen.getByRole("button", { current: "date" });
  expect(current.getAttribute("aria-label")).toMatch(/Reading/);
  expect(current.getAttribute("aria-label")).not.toContain("Rest");
  fireEvent.keyDown(current, { key: "ArrowLeft" });
  expect(screen.getByText("1 word encounter")).toBeTruthy();
  expect(screen.getByText("4 min")).toBeTruthy();
  fireEvent.click(button("Show date list"));
  const entries = within(screen.getByRole("list")).getAllByRole("button");
  expect(entries[0].textContent).toContain("4 word encounters");
  expect(entries[1].textContent).toContain("1 word encounter");
  expect(entries[2].textContent).toContain("0 word encounters");
});

it("does not report zero Reader encounters with an older server", () => {
  open();
  fireEvent.keyDown(screen.getByRole("button", { current: "date" }), {
    key: "ArrowLeft",
  });
  expect(screen.getByText("Count unavailable")).toBeTruthy();
  expect(screen.queryByText("0 word encounters")).toBeNull();
});

it("identifies a cached view while new history is pending", () => {
  render(
    <StreakCalendar days={sample()} streak={0} checking close={vi.fn()} />,
  );
  expect(screen.getByRole("status").textContent).toMatch(/Updating history/);
  expect(screen.queryByText("Rest day · No measured activity")).toBeNull();
  fireEvent.click(button("Show date list"));
  expect(screen.getAllByText("Sync pending").length).toBe(87);
  expect(screen.queryByText("Rest day")).toBeNull();
});
