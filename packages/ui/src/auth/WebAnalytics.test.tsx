// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "@supabase/supabase-js";
import type { ComponentType } from "react";
import type { trackAnalyticsEvent } from "../lib/analytics";

let trackEvent: typeof trackAnalyticsEvent;

type BeforeSend = (event: { properties: Record<string, unknown> }) => unknown;

const { auth, sdk, simulation } = vi.hoisted(() => {
  const auth = {
    session: null as Session | null,
    consent: "accepted",
    apiToken: "",
    mountTokens: [] as string[],
    resetRoute: vi.fn(),
    notify: (_session: Session | null) => {},
    signOut: vi.fn(),
  };
  const events: { event: string; distinctId: string }[] = [];
  const sdk = {
    userId: undefined as string | undefined,
    events,
    beforeSend: ((event) => event) as BeforeSend,
    init: vi.fn((_key: string, config: { before_send: BeforeSend }) => {
      sdk.beforeSend = config.before_send;
      if (sdk.userId) sdk.capture("$pageview");
    }),
    identify: vi.fn((userId: string) => {
      sdk.userId = userId;
    }),
    reset: vi.fn(() => {
      sdk.userId = undefined;
    }),
    register: vi.fn(),
    setInternalOrTestUser: vi.fn(),
    get_property: (key: string) =>
      key === "$user_id" ? sdk.userId : undefined,
    capture(event: string) {
      const distinctId = sdk.userId ?? "anonymous";
      if (sdk.beforeSend({ properties: { distinct_id: distinctId } })) {
        events.push({ event, distinctId });
      }
    },
  };
  const simulation = { enabled: false, simulate: vi.fn(), done: vi.fn() };
  return { auth, sdk, simulation };
});

vi.mock("../../../../apps/web/node_modules/posthog-js", () => ({
  default: sdk,
}));
vi.mock("@savi/ui", async () => {
  const analytics = await import("../lib/analytics");
  const { useLayoutEffect, useState } = await import("react");
  const { default: AddSimulationFlow } =
    await import("../views/AddSimulationFlow");
  trackEvent = analytics.trackAnalyticsEvent;
  return {
    ...analytics,
    ...(await import("../lib/analyticsPrivacy")),
    AuthGate: (await import("./AuthGate")).default,
    createAuthClient: () => ({
      auth: {
        getSession: async () => ({ data: { session: auth.session } }),
        onAuthStateChange: (
          callback: (event: string, session: Session | null) => void,
        ) => {
          auth.notify = (session) => {
            auth.session = session;
            callback(session ? "TOKEN_REFRESHED" : "SIGNED_OUT", session);
          };
          return { data: { subscription: { unsubscribe() {} } } };
        },
        signOut: auth.signOut,
      },
    }),
    App: ({ onSignOut }: { onSignOut(): void }) => {
      const [open, setOpen] = useState(false);
      useLayoutEffect(() => {
        auth.mountTokens.push(auth.apiToken);
      }, []);
      return (
        <>
          <button onClick={onSignOut}>Sign out</button>
          {simulation.enabled && (
            <button onClick={() => setOpen(true)}>Open simulation</button>
          )}
          {open && (
            <AddSimulationFlow
              mediaType="movie"
              prefill={null}
              onClose={() => setOpen(false)}
              onDone={simulation.done}
            />
          )}
        </>
      );
    },
  };
});
vi.mock("./LoginForm", () => ({ default: () => <button>Login</button> }));
vi.mock("../lib/captureConsent", () => ({
  loadCaptureConsent: vi.fn(),
  resetCaptureConsent: vi.fn(),
  useConsentState: () => ({ status: auth.consent }),
}));
vi.mock("../lib/audioSyncSettings", () => ({
  loadAudioSync: async () => "loaded",
  resetAudioSync: vi.fn(),
}));
vi.mock("../lib/appLang", () => ({
  loadAppLang: async () => "loaded",
  languageChoice: () => 0,
  resetAppLang: vi.fn(),
  useAppLang: () => "ja",
}));
vi.mock("../lib/condensedPlayback", () => ({
  loadCondensedPlayback: async () => "loaded",
  playbackChoice: () => 0,
  resetCondensedPlayback: vi.fn(),
}));
vi.mock("../lib/transcriptSyncSettings", () => ({
  loadTranscriptSync: vi.fn(),
  resetTranscriptSync: vi.fn(),
}));
vi.mock("../lib/wordToolsPreference", () => ({
  loadWordToolsPreference: vi.fn(),
  resetWordToolsPreference: vi.fn(),
}));
vi.mock("../lib/instances", () => ({
  drive: { clearToken: vi.fn() },
  api: {
    getSettings: async () => ({}),
    setToken: (token: string) => {
      auth.apiToken = token;
    },
    getReviewOverview: async () => ({ throughputPerDay: 20 }),
    engagementStats: async () => ({ totals: { watchMs: 0, relistenMs: 0 } }),
    listApiKeys: async () => ({ keys: [{}] }),
    mediaSearch: async () => ({
      results: [{ tmdbId: 1, title: "Fixture film", year: 2000 }],
    }),
    movieDetail: async () => ({
      title: "Fixture film",
      posterUrl: null,
      rating: null,
      genres: [],
      runtimeMinutes: 90,
    }),
    fetchMediaSubtitles: async () => ({
      episodeNumber: 1,
      lemmaCounts: [],
      tokenCount: 8,
      speakingMs: 1000,
      cueCount: 1,
    }),
    simulateMedia: simulation.simulate,
  },
  positions: { setUser: vi.fn() },
}));
vi.mock("../lib/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/navigation")>()),
  resetRoute: auth.resetRoute,
  setRouteSalt: vi.fn(),
}));

function session(id: string, accessToken = "synthetic-token"): Session {
  return {
    access_token: accessToken,
    refresh_token: "synthetic-refresh",
    expires_in: 3600,
    token_type: "bearer",
    user: {
      id,
      aud: "authenticated",
      app_metadata: {},
      user_metadata: {},
      created_at: "",
    },
  };
}

async function renderWebApp() {
  const apps = import.meta.glob<{ default: ComponentType }>(
    "../../../../apps/web/src/App.tsx",
  );
  const { default: App } = await apps["../../../../apps/web/src/App.tsx"]();
  const view = render(<App />, { reactStrictMode: true });
  return { ...view, rerenderApp: () => view.rerender(<App />) };
}

function track(event: string) {
  trackEvent({ event, properties: { count: 1 } });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("VITE_SUPABASE_URL", "http://localhost");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "synthetic");
  vi.stubEnv("VITE_POSTHOG_KEY", "phc_synthetic");
  vi.stubEnv("VITE_POSTHOG_HOST", "http://localhost");
  vi.stubEnv("VITE_POSTHOG_ENABLE_IN_DEV", "1");
  vi.stubGlobal("__SAVI_VERSION__", "qa");
  auth.session = null;
  auth.consent = "accepted";
  auth.apiToken = "";
  auth.mountTokens.length = 0;
  auth.signOut.mockReset().mockResolvedValue({ error: null });
  simulation.enabled = false;
  simulation.simulate.mockReset();
  sdk.events.length = 0;
  sdk.userId = undefined;
});

afterEach(async () => {
  cleanup();
  await Promise.resolve();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("clear analytics when the session ends", async () => {
  auth.session = session("qa-a");
  await renderWebApp();
  await screen.findByRole("button", { name: "Sign out" });
  expect(sdk.identify).toHaveBeenCalledExactlyOnceWith("qa-a");
  track("signed_in");
  act(() => auth.notify(null));
  await screen.findByRole("button", { name: "Login" });
  expect(sdk.register).toHaveBeenLastCalledWith({ app_version: "qa" });
  expect(sdk.register).toHaveBeenCalledTimes(2);
  track("signed_out");
  sdk.capture("$autocapture");
  expect(sdk.events).toEqual([
    { event: "signed_in", distinctId: "qa-a" },
    { event: "$autocapture", distinctId: "anonymous" },
  ]);
}, 15_000);

it("keep identity on refresh and reset it on switch or unmount", async () => {
  auth.session = session("qa-a");
  sdk.userId = "qa-a";
  const { unmount } = await renderWebApp();
  await screen.findByRole("button", { name: "Sign out" });
  act(() => auth.notify(session("qa-a", "refreshed-token")));
  track("refreshed");
  expect(auth.resetRoute).not.toHaveBeenCalled();
  expect(sdk.identify).not.toHaveBeenCalled();
  expect(sdk.reset).toHaveBeenCalledTimes(0);

  act(() => auth.notify(session("qa-b")));
  await screen.findByRole("button", { name: "Sign out" });
  track("switched");
  expect(auth.resetRoute).toHaveBeenCalledTimes(1);
  expect(sdk.reset).toHaveBeenCalledTimes(1);

  unmount();
  track("unmounted");
  await Promise.resolve();
  expect(sdk.userId).toBeUndefined();
  expect(sdk.events).toEqual([
    { event: "refreshed", distinctId: "qa-a" },
    { event: "switched", distinctId: "qa-b" },
  ]);
});

it("stop forwarding as soon as sign-out begins", async () => {
  auth.session = session("qa-a");
  await renderWebApp();
  const signOut = await screen.findByRole("button", { name: "Sign out" });
  await act(async () => {
    fireEvent.click(signOut);
  });
  expect(auth.signOut).toHaveBeenCalledOnce();
  act(() => auth.notify(session("qa-a", "refreshed-before-sign-out")));
  track("pending_sign_out");
  sdk.capture("$autocapture");
  act(() => auth.notify(null));
  expect(sdk.reset).toHaveBeenCalledOnce();
  expect(sdk.events).toEqual([
    { event: "$autocapture", distinctId: "anonymous" },
  ]);
});

it.each(["returns an error", "rejects"])(
  "resumes the same user's analytics when sign-out %s",
  async (failure) => {
    auth.session = session("qa-a");
    const result = deferred<{ error: Error }>();
    auth.signOut.mockReturnValue(result.promise);
    await renderWebApp();
    const signOut = await screen.findByRole("button", { name: "Sign out" });
    fireEvent.click(signOut);
    fireEvent.click(signOut);
    act(() => auth.notify(session("qa-a", "pending-refresh")));
    track("pending");
    expect(sdk.events).toEqual([]);

    await act(async () => {
      const error = new Error("synthetic sign-out failure");
      if (failure === "rejects") result.reject(error);
      else result.resolve({ error });
    });
    act(() => auth.notify(session("qa-a", "later-refresh")));
    track("waiting_for_user");
    expect(sdk.events).toEqual([]);
    fireEvent.click(
      await screen.findByRole("button", { name: "Stay signed in" }),
    );
    await screen.findByRole("button", { name: "Sign out" });
    track("resumed");
    expect(sdk.events).toEqual([{ event: "resumed", distinctId: "qa-a" }]);
    expect(sdk.identify.mock.calls).toEqual([["qa-a"], ["qa-a"]]);
    expect(auth.signOut).toHaveBeenCalledOnce();
  },
);

it.each(["account switch", "auth changes before React renders", "unmount"])(
  "ignores a late sign-out failure after %s",
  async (exit) => {
    auth.session = session("qa-a");
    const result = deferred<{ error: Error }>();
    auth.signOut.mockReturnValue(result.promise);
    const { unmount } = await renderWebApp();
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    if (exit === "account switch") act(() => auth.notify(session("qa-b")));
    else if (exit === "auth changes before React renders")
      auth.session = session("qa-b");
    else unmount();

    await act(async () =>
      result.resolve({ error: new Error("synthetic retryable error") }),
    );
    track("after_failure");
    expect(sdk.identify.mock.calls).toEqual(
      exit === "account switch" ? [["qa-a"], ["qa-b"]] : [["qa-a"]],
    );
    expect(sdk.events).toEqual(
      exit === "account switch"
        ? [{ event: "after_failure", distinctId: "qa-b" }]
        : [],
    );
  },
);

it.each(["token refresh", "account switch"])(
  "scopes a deferred simulation completion across %s",
  async (transition) => {
    auth.session = session("qa-a");
    simulation.enabled = true;
    const result = deferred<{ id: string }>();
    simulation.simulate.mockReturnValue(result.promise);
    await renderWebApp();
    fireEvent.click(
      await screen.findByRole("button", { name: "Open simulation" }),
    );
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "Fixture film" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByText("Fixture film"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Prepare subtitles" }),
    );
    await waitFor(() => expect(simulation.simulate).toHaveBeenCalledOnce());
    sdk.events.length = 0;
    auth.mountTokens.length = 0;

    const userId = transition === "account switch" ? "qa-b" : "qa-a";
    await act(async () => auth.notify(session(userId, "fresh-token")));
    await act(async () => result.resolve({ id: "synthetic-result" }));
    if (userId === "qa-b") {
      expect(new Set(auth.mountTokens)).toEqual(new Set(["fresh-token"]));
      expect(sdk.events).toEqual([]);
      expect(simulation.done).not.toHaveBeenCalled();
      expect(screen.queryByTestId("add-simulation-flow")).toBeNull();
      track("new_account");
      expect(sdk.events).toEqual([
        { event: "new_account", distinctId: "qa-b" },
      ]);
    } else {
      expect(auth.mountTokens).toEqual([]);
      expect(simulation.done).toHaveBeenCalledExactlyOnceWith({
        id: "synthetic-result",
      });
      expect(sdk.events).toEqual([
        { event: "show_simulation_completed", distinctId: "qa-a" },
      ]);
    }
  },
);

it("clears an SDK identity left behind on a signed-out boot", async () => {
  sdk.userId = "qa-a";
  await renderWebApp();
  await screen.findByRole("button", { name: "Login" });
  // AuthGate clears the identity in an effect after rendering Login.
  await waitFor(() => expect(sdk.reset).toHaveBeenCalledOnce());
  track("signed_out");
  sdk.capture("$autocapture");
  expect(sdk.reset).toHaveBeenCalledOnce();
  expect(sdk.events).toEqual([
    { event: "$autocapture", distinctId: "anonymous" },
  ]);
});

it("release the identity until consent is restored", async () => {
  auth.session = session("qa-a");
  const { rerenderApp } = await renderWebApp();
  await screen.findByRole("button", { name: "Sign out" });

  auth.consent = "unknown";
  rerenderApp();
  track("hidden");
  sdk.capture("$autocapture");
  await Promise.resolve();
  expect(sdk.userId).toBeUndefined();

  auth.consent = "accepted";
  rerenderApp();
  track("remounted");
  expect(sdk.events).toEqual([{ event: "remounted", distinctId: "qa-a" }]);
});

it("keeps analytics disabled when a key is missing", async () => {
  vi.stubEnv("VITE_POSTHOG_KEY", "");
  auth.session = session("qa-a");
  await renderWebApp();
  await screen.findByRole("button", { name: "Sign out" });
  track("disabled");
  expect(sdk.init).not.toHaveBeenCalled();
  expect(sdk.events).toEqual([]);
});
