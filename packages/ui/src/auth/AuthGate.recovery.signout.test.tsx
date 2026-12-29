// @vitest-environment jsdom
import {
  mount,
  mocks,
  accepted,
  props,
} from "./AuthGate.recovery.testFixtures";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import AuthGate from "./AuthGate";

it("keeps sign-out visible while mobile finishes a pending login", async () => {
  mocks.settings.mockResolvedValue(accepted);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const signOutSession = vi.fn(async () => {
    await pending;
    throw new Error("offline");
  });
  render(<AuthGate {...props} signOutSession={signOutSession} />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(screen.getByRole("status").textContent).toMatch(/signing out/i);
  expect(screen.queryByText("Library and upload loop")).toBeNull();
  expect(signOutSession).toHaveBeenCalledOnce();
  expect(mocks.signOut).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(screen.getByRole("alert").textContent).toMatch(/could not finish/i);
  expect(mocks.signOut).not.toHaveBeenCalled();
});

it("keeps a startup guest separate when a saved session arrives", async () => {
  mocks.session = null;
  mocks.startup = "Offline";
  const view = await mount();
  fireEvent.click(screen.getByRole("button", { name: "Back to welcome" }));
  mocks.session = { access_token: "first", user: { id: "alice" } };
  mocks.startup = null;
  mocks.settings.mockResolvedValue(accepted);
  view.rerender(<AuthGate {...props} />);
  await act(async () => {});
  expect(screen.getByText("Try a Japanese story")).toBeTruthy();
  expect(mocks.settings).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Retry sign-in" }));
  await act(async () => {});
  expect(screen.getByText("Library and upload loop")).toBeTruthy();
});

it("can cancel sign-out and reconnect before sending queued work", async () => {
  await mount();
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await act(async () => {});
  expect(screen.getByText(/1 book.*2 study events/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => {});
  expect(mocks.signOut).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await act(async () => {});
  mocks.settings.mockResolvedValue(accepted);
  fireEvent.click(screen.getByRole("button", { name: "Reconnect to sync" }));
  await act(async () => {});
  expect(screen.getByText("Library and upload loop")).toBeTruthy();
  expect(mocks.signOut).not.toHaveBeenCalled();
});

it("shows a failed sign-out instead of silently ignoring it", async () => {
  await mount();
  mocks.signOut.mockResolvedValue({ error: new Error("offline") });
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await act(async () => {});
  expect(mocks.signOut).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sign out anyway" }));
  await act(async () => {});
  expect(screen.getByText(/Sign out could not finish/)).toBeTruthy();
});

it("rechecks consent on token refresh before continuing capture", async () => {
  mocks.settings.mockResolvedValueOnce(accepted);
  const view = await mount();
  expect(screen.getByText("Library and upload loop")).toBeTruthy();
  mocks.settings.mockResolvedValueOnce({ settings: {} });
  await act(async () => {
    mocks.session = { access_token: "fresh", user: { id: "alice" } };
    view.rerender(<AuthGate {...props} />);
  });
  expect(screen.getByText("Consent required")).toBeTruthy();
  expect(screen.queryByText("Library and upload loop")).toBeNull();
});

it("keeps sync unmounted until a failed sign-out is dismissed", async () => {
  mocks.settings.mockResolvedValue(accepted);
  let fail!: (reason: Error) => void;
  mocks.signOut.mockImplementationOnce(
    () => new Promise((_, reject) => (fail = reject)),
  );
  const view = await mount();
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(screen.queryByText("Library and upload loop")).toBeNull();
  await act(async () => fail(new Error("offline")));
  expect(screen.getByRole("alert").textContent).toContain("could not finish");
  mocks.session = { user: { id: "alice" }, access_token: "renewed" };
  view.rerender(<AuthGate {...props} />);
  await act(async () => {});
  expect(screen.queryByText("Library and upload loop")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
  await act(async () => {});
  expect(screen.getByText("Library and upload loop")).toBeTruthy();
});

it("ignores late sign-out errors from the previous account", async () => {
  mocks.settings.mockResolvedValue(accepted);
  let fail!: (reason: Error) => void;
  mocks.signOut.mockImplementationOnce(
    () => new Promise((_, reject) => (fail = reject)),
  );
  const view = await mount();
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  mocks.session = { user: { id: "bob" }, access_token: "other" };
  view.rerender(<AuthGate {...props} />);
  await act(async () => fail(new Error("offline")));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Library and upload loop")).toBeTruthy();
});

it("keeps sync stopped on sign-out retry through SIGNED_OUT", async () => {
  mocks.settings.mockResolvedValue(accepted);
  mocks.signOut
    .mockResolvedValueOnce({ error: new Error("offline") })
    .mockResolvedValueOnce({ error: null });
  const view = await mount();
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Retry sign out" }));
  await act(async () => {});
  expect(mocks.signOut).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Library and upload loop")).toBeNull();
  mocks.session = null;
  view.rerender(<AuthGate {...props} />);
  await act(async () => {});
  expect(screen.getByText("Sign in")).toBeTruthy();
  expect(screen.queryByText("Library and upload loop")).toBeNull();
});
