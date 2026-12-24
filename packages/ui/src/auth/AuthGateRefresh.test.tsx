// @vitest-environment jsdom
import { useEffect } from "react";
import { render, act, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  session: { access_token: "first", user: { id: "alice" } },
  setToken: vi.fn(),
  unmount: vi.fn(),
  consent: vi.fn(),
  settings: vi.fn().mockResolvedValue({ settings: {} }),
  reconnect: vi.fn(),
}));
vi.mock("./useSession", () => ({
  useSession: () => ({
    session: mocks.session,
    ready: true,
    error: null,
    retry: vi.fn(),
  }),
}));
vi.mock("../lib/instances", () => ({
  api: {
    setToken: mocks.setToken,
    baseUrl: "https://savi.test",
    getSettings: mocks.settings,
    settingsRetryDelay: () => 0,
    retrySettingsConnection: mocks.reconnect,
  },
  drive: { clearToken: vi.fn() },
  positions: { setUser: vi.fn() },
}));
vi.mock("../lib/captureConsent", () => ({
  useConsentState: () => ({ status: "accepted" }),
  loadCaptureConsent: mocks.consent,
  resetCaptureConsent: vi.fn(),
}));
vi.mock("../lib/audioSyncSettings", () => ({
  loadAudioSync: vi.fn().mockResolvedValue("loaded"),
  resetAudioSync: vi.fn(),
}));
vi.mock("../lib/condensedPlayback", () => ({
  playbackChoice: () => 0,
  loadCondensedPlayback: vi.fn().mockResolvedValue("loaded"),
  resetCondensedPlayback: vi.fn(),
}));
vi.mock("../lib/appLang", () => ({
  languageChoice: () => 0,
  loadAppLang: vi.fn().mockResolvedValue("loaded"),
  resetAppLang: vi.fn(),
}));
vi.mock("./ConsentScreen", () => ({ default: () => null }));
vi.mock("./LoginForm", () => ({ default: () => null }));
import AuthGate from "./AuthGate";
import { ApiClient } from "../lib/api";
import { getTranscriptSync } from "../lib/transcriptSyncSettings";
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it(
  "installs the token before child effects, and preserves the player " +
    "during token refresh",
  async () => {
    function Player() {
      useEffect(() => {
        expect(mocks.setToken).toHaveBeenCalledWith("first");
        return mocks.unmount;
      }, []);
      return <p>Playing</p>;
    }
    const client = {} as never;
    const signedIn = () => <Player />;
    const view = render(<AuthGate client={client} signedIn={signedIn} />);
    await view.findByText("Playing");
    await act(async () => {
      mocks.session = { access_token: "refreshed", user: { id: "alice" } };
      view.rerender(<AuthGate client={client} signedIn={signedIn} />);
    });
    expect(mocks.setToken).toHaveBeenLastCalledWith("refreshed");
    expect(mocks.unmount).not.toHaveBeenCalled();
    expect(mocks.consent).toHaveBeenCalledTimes(2);
    expect(mocks.consent).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ retry: true }),
    );
  },
);

it.each([true, false])(
  "admits offline sessions, then checks live transcript consent (%s)",
  async (enabled) => {
    const snapshot = (value: boolean) =>
      JSON.stringify({
        settings: { transcriptSync: { value: { enabled: value } } },
      });
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(snapshot(true), {
          headers: { "x-savi-offline": "1" },
        }),
      )
      .mockResolvedValueOnce(new Response(snapshot(enabled)));
    const client = new ApiClient({
      fetchFn,
      defaultOrigin: "https://example.invalid",
    });
    mocks.settings
      .mockImplementationOnce(() => client.getSettings())
      .mockImplementationOnce(() => client.getSettings());
    mocks.reconnect.mockImplementationOnce(() =>
      client.retrySettingsConnection(),
    );
    const view = render(
      <AuthGate client={{} as never} signedIn={() => <p>Offline library</p>} />,
    );
    await view.findByText("Offline library");
    expect(getTranscriptSync().enabled).toBe(false);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(getTranscriptSync().enabled).toBe(enabled);
    expect(view.queryByRole("alert")).toBeNull();
  },
);
