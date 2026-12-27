// @vitest-environment jsdom
import { createElement } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import NetflixImportPreview from "./NetflixImportPreview";
import type { NetflixPreviewRow } from "../lib/netflixPreview";
afterEach(cleanup);
const rows: NetflixPreviewRow[] = [2, 1].map((n) => ({
  row: {
    title: `Show: Episode ${n}`,
    date: "2026-09-01",
    ordinal: 0,
    line: n + 1,
  },
  identity: {
    mediaType: "tv",
    tmdbId: 1,
    title: "Show",
    season: 1,
    episode: n,
    runtimeMinutes: 24,
  },
  status: "ready",
}));
function props() {
  return {
    rows,
    busy: false,
    onMatch: vi.fn(),
    onRuntime: vi.fn(),
    onRuntimeBatch: vi.fn(),
    onSkip: vi.fn(),
    onOverrideCapture: vi.fn(),
  };
}
it(
  "starts collapsed, opens all episodes together and routes actions to the " +
    "original row",
  () => {
    const p = props();
    render(createElement(NetflixImportPreview, p));
    const show = screen.getByRole("button", {
      name: /Show.*2 viewing records/,
    });
    expect(show.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Show: Episode 1")).toBeNull();
    fireEvent.click(show);
    const episodeRows = screen.getAllByRole("row").slice(1);
    expect(within(episodeRows[0]).getByText("Show: Episode 1")).toBeTruthy();
    fireEvent.click(
      within(episodeRows[0]).getByRole("button", { name: "Change match" }),
    );
    expect(p.onMatch).toHaveBeenCalledWith(1);
    fireEvent.click(
      within(episodeRows[0]).getByRole("checkbox", {
        name: "Skip this record",
      }),
    );
    expect(p.onSkip).toHaveBeenCalledWith(1, true);
    fireEvent.click(show);
    expect(screen.queryByText("Show: Episode 1")).toBeNull();
  },
);
it(
  "filters to shows requiring review and keeps controls disabled during " +
    "import",
  () => {
    const p = props();
    render(createElement(NetflixImportPreview, { ...p, busy: true }));
    fireEvent.click(
      screen.getByRole("button", { name: /Show.*2 viewing records/ }),
    );
    expect(
      screen
        .getAllByRole("button", { name: "Change match" })
        .every((b) => (b as HTMLButtonElement).disabled),
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Needs review only" }),
    );
    expect(screen.getByText("No shows match this filter.")).toBeTruthy();
  },
);
it(
  "applies a runtime estimate only to missing-runtime episodes in the " +
    "expanded show",
  () => {
    const p = props();
    const onRuntimeBatch = vi.fn();
    const mixed: NetflixPreviewRow[] = [
      rows[0],
      { ...rows[1], status: "needs-runtime" },
      {
        ...rows[1],
        row: { ...rows[1].row, title: "Show: Episode 3" },
        status: "needs-runtime",
      },
    ];
    render(
      createElement(NetflixImportPreview, {
        ...p,
        rows: mixed,
        onRuntimeBatch,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Show.*3 viewing records/ }),
    );
    fireEvent.change(
      screen.getByRole("spinbutton", {
        name: "Estimate per episode (minutes)",
      }),
      { target: { value: "20" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Apply estimate to 2 episodes" }),
    );
    expect(onRuntimeBatch).toHaveBeenCalledWith([1, 2], 20);
  },
);
it(
  "discards AI suggestions when a row is skipped while the request is " +
    "running",
  async () => {
    let resolve: (value: any) => void = () => {};
    const onSuggest = vi.fn(
      () =>
        new Promise<any>((r) => {
          resolve = r;
        }),
    );
    const onApplySuggestions = vi.fn();
    const p = {
      ...props(),
      rows: [{ ...rows[0], identity: null, status: "needs-match" as const }],
      onSuggest,
      onApplySuggestions,
    };
    const view = render(createElement(NetflixImportPreview, p));
    fireEvent.click(
      screen.getByRole("button", { name: /Show.*1 viewing record/ }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Suggest matches with AI" }),
    );
    view.rerender(
      createElement(NetflixImportPreview, {
        ...p,
        rows: [{ ...p.rows[0], skip: true }],
      }),
    );
    const { act } = await import("@testing-library/react");
    await act(async () =>
      resolve({
        suggestions: [
          { index: 0, identity: rows[0].identity, reason: "stale" },
        ],
        candidates: 1,
        unresolved: 0,
      }),
    );
    expect(screen.queryByText("stale")).toBeNull();
    expect(onApplySuggestions).not.toHaveBeenCalled();
  },
);

it("shows the eligible count even when filtering and imports on demand", () => {
  const onImport = vi.fn();
  render(
    createElement(NetflixImportPreview, {
      ...props(),
      eligible: 1,
      onImport,
      source: "Test · ja · Asia/Tokyo",
    }),
  );
  expect(screen.getByText("Test · ja · Asia/Tokyo")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Needs review only"));
  expect(onImport).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", {
      name: "Import 1 viewing record",
    }),
  );
  expect(onImport).toHaveBeenCalledTimes(1);
});
