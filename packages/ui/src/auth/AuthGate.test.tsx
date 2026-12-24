// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { api } from "../lib/instances";
import { getAppLang, setAppLang, resetAppLang } from "../lib/appLang";
import { getAudioSync } from "../lib/audioSyncSettings";
import { getCondensedPlayback } from "../lib/condensedPlayback";
import { getConsentState, resetCaptureConsent } from "../lib/captureConsent";
import AuthGate from "./AuthGate";

let account = "A";
vi.mock("./useSession", () => ({
  useSession: () => ({
    ready: true,
    session: { access_token: "dev:" + account, user: { id: account } },
  }),
}));
vi.mock("../lib/instances", async () => {
  const { ApiClient } = await import("../lib/api");
  return {
    api: new ApiClient({ storage: localStorage, defaultOrigin: "http://test" }),
    drive: { clearToken: vi.fn() },
    positions: { setUser: vi.fn() },
  };
});
vi.mock("../lib/navigation", () => ({
  resetRoute: vi.fn(),
  setRouteSalt: vi.fn(),
}));
vi.mock("./ConsentScreen", () => ({ default: () => "Disclosure" }));
vi.mock("./LoginForm", () => ({ default: () => null }));

const accepted = {
  captureConsent: { value: { version: 1, acceptedAtMs: 10 } },
  targetLanguage: { value: "de" },
  condensedPlayback: { value: { enabled: true } },
  audioSync: { value: { enabled: true } },
};
const reply = (body: unknown) => new Response(JSON.stringify(body));
const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
afterEach(() => {
  cleanup();
  resetCaptureConsent();
  resetAppLang();
  localStorage.clear();
  account = "A";
  api.setToken("");
  vi.useRealTimers();
});

it.each([false, true])("recovers startup settings, edited=%s", async (edit) => {
  vi.useFakeTimers();
  setAppLang("ja");
  const fetch = vi
    .fn<() => Promise<Response>>()
    .mockResolvedValueOnce(reply({}))
    .mockResolvedValueOnce(reply({ settings: accepted }));
  api.setFetchFn(fetch);
  const signedIn = vi.fn(() =>
    [getAppLang(), getAudioSync().enabled, getCondensedPlayback().enabled].join(
      "/",
    ),
  );
  const view = render(
    <AuthGate client={{} as SupabaseClient} signedIn={signedIn} />,
  );
  await flush(100);
  expect(signedIn).not.toHaveBeenCalled();
  if (edit) setAppLang("fr");
  await flush(6000);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(signedIn.mock.results[0].value).toBe(
    (edit ? "fr" : "de") + "/true/true",
  );
  expect(view.container.textContent).toContain("/true/true");
});

it("retries startup immediately after a transient failure", async () => {
  vi.useFakeTimers();
  const fetch = vi
    .fn<() => Promise<Response>>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(reply({ settings: accepted }));
  api.setFetchFn(fetch);
  const signedIn = vi.fn(() => "Signed in");
  const view = render(
    <AuthGate client={{} as SupabaseClient} signedIn={signedIn} />,
  );
  await flush();
  expect(signedIn).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole("button", { name: "Retry now" }));
  await flush();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(view.getByText("Signed in")).toBeTruthy();
});

it("uses account preferences when cloud rows are absent", async () => {
  vi.useFakeTimers();
  const fetch = vi
    .fn<() => Promise<Response>>()
    .mockResolvedValueOnce(reply({ settings: accepted }))
    .mockImplementation(async () =>
      reply({ settings: { captureConsent: accepted.captureConsent } }),
    );
  api.setFetchFn(fetch);
  const signedIn = () =>
    [account, getAppLang(), getCondensedPlayback().enabled].join("/");
  const gate = () => (
    <AuthGate client={{} as SupabaseClient} signedIn={signedIn} />
  );
  const view = render(gate());
  await flush();
  expect(view.container.textContent).toBe("A/de/true");
  account = "B";
  view.rerender(gate());
  await flush();
  expect(view.container.textContent).toBe("B/ja/false");
  account = "A";
  view.rerender(gate());
  await flush();
  expect(view.container.textContent).toBe("A/de/false");
});

it("blocks direct account replacement until fresh consent", async () => {
  vi.useFakeTimers();
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => (finish = resolve));
  api.setFetchFn(
    vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(reply({ settings: accepted }))
      .mockReturnValueOnce(pending),
  );
  const signedIn = vi.fn(() => account);
  const gate = () => (
    <AuthGate client={{} as SupabaseClient} signedIn={signedIn} />
  );
  const view = render(gate());
  await flush();
  expect(view.container.textContent).toBe("A");
  signedIn.mockClear();
  account = "B";
  view.rerender(gate());
  expect(view.container.textContent).toContain("Loading");
  finish(reply({ settings: {} }));
  await flush();
  expect(view.container.textContent).toBe("Disclosure");
  expect(signedIn).not.toHaveBeenCalled();
});

it.each([200, 503])("ignores stopped loads with status %i", async (status) => {
  vi.useFakeTimers();
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => (finish = resolve));
  api.setToken("dev:A");
  api.setFetchFn(vi.fn<() => Promise<Response>>().mockReturnValueOnce(pending));
  const gate = () => (
    <AuthGate client={{} as SupabaseClient} signedIn={() => account} />
  );
  const view = render(gate());
  const before = getConsentState();
  view.unmount();
  finish(new Response(JSON.stringify({ settings: accepted }), { status }));
  await flush(7000);
  expect(getConsentState()).toBe(before);
  api.setToken("dev:B");
  api.setFetchFn(async () => reply({ settings: {} }));
  account = "B";
  render(gate());
  await flush();
  expect(getConsentState().status).toBe("needed");
});

it("keeps a local language private when the cloud row is missing", async () => {
  vi.useFakeTimers();
  localStorage.setItem("savi.lang", "fr");
  const settings = { captureConsent: accepted.captureConsent };
  const fetch = vi.fn(async () => reply({ settings }));
  api.setFetchFn(fetch);
  const gate = () => (
    <AuthGate client={{} as SupabaseClient} signedIn={() => getAppLang()} />
  );
  account = "spanish";
  const view = render(gate());
  await flush();
  expect(getAppLang()).toBe("ja");
  setAppLang("es");
  account = "other";
  view.rerender(gate());
  await flush();
  expect(view.container.textContent).toBe("ja");
  account = "spanish";
  view.rerender(gate());
  await flush();
  expect(view.container.textContent).toBe("es");
  view.unmount();
  const again = render(gate());
  await flush();
  expect(again.container.textContent).toBe("es");
  expect(fetch).toHaveBeenCalledTimes(3);
});
