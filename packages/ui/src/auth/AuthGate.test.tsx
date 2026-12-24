// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { api } from "../lib/instances";
import { getAppLang, setAppLang } from "../lib/appLang";
import { getAudioSync } from "../lib/audioSyncSettings";
import { getCondensedPlayback } from "../lib/condensedPlayback";
import {
  getConsentState,
  resetCaptureConsent,
  watchCaptureConsent,
} from "../lib/captureConsent";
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
  const before = getConsentState();
  const stop = watchCaptureConsent(api);
  stop();
  finish(new Response(JSON.stringify({ settings: accepted }), { status }));
  await flush(7000);
  expect(getConsentState()).toBe(before);
  api.setToken("dev:B");
  api.setFetchFn(async () => reply({ settings: {} }));
  const replace = watchCaptureConsent(api);
  await flush();
  expect(getConsentState().status).toBe("needed");
  replace();
});
