// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import LanguagePack from "./LanguagePack";

afterEach(cleanup);

const missing = { bytes: 11141155, ready: false };
const ready = { ...missing, ready: true };

it("never downloads on a language change", async () => {
  const client = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(missing);
  const view = render(<LanguagePack client={client} lang="ja" settings />);
  await vi.waitFor(() => expect(client).toHaveBeenCalledWith("ja", false));
  expect(screen.queryByRole("complementary")).toBeNull();
  view.rerender(<LanguagePack client={client} lang="es" settings />);
  await screen.findByRole("button", { name: "Download · 11.1 MB" });
  expect(client.mock.calls).toEqual([
    ["ja", false],
    ["es", false],
  ]);
});

it("retries a failed transfer and shows offline readiness", async () => {
  const client = vi
    .fn()
    .mockResolvedValueOnce(missing)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(ready);
  const open = vi.fn();
  render(
    <LanguagePack client={client} lang="es" settings openExternal={open} />,
  );
  fireEvent.click(await screen.findByText(/Download ·/));
  fireEvent.click(await screen.findByText("Retry"));
  await screen.findByText(/Ready offline/);
  expect(client.mock.calls).toEqual([
    ["es", false],
    ["es", true],
    ["es", true],
  ]);
  fireEvent.click(screen.getByText("ODbL 1.0"));
  expect(open).toHaveBeenCalledWith(
    "https://opendatacommons.org/licenses/odbl/1-0/",
  );
});

it("keeps a late Spanish completion out of French settings", async () => {
  let finish!: (value: typeof ready) => void;
  const client = vi
    .fn()
    .mockResolvedValueOnce(missing)
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          finish = done;
        }),
    )
    .mockResolvedValueOnce(missing);
  const view = render(<LanguagePack client={client} lang="es" settings />);
  fireEvent.click(await screen.findByText(/Download ·/));
  expect(screen.getByRole("button").hasAttribute("disabled")).toBe(true);
  view.rerender(<LanguagePack client={client} lang="fr" settings />);
  finish(ready);
  await screen.findByText("Français word forms");
  expect(screen.queryByText(/Ready offline/)).toBeNull();
  expect(client.mock.calls.at(-1)).toEqual(["fr", false]);
});

it("can defer until Settings without accepting a download", async () => {
  const client = vi.fn().mockResolvedValue(missing);
  const view = render(
    <LanguagePack client={client} lang="es" settings={false} />,
  );
  fireEvent.click(await screen.findByText("Later"));
  expect(screen.queryByRole("complementary")).toBeNull();
  view.rerender(<LanguagePack client={client} lang="es" settings />);
  await screen.findByText(/Download ·/);
  expect(client.mock.calls).toEqual([["es", false]]);
});
