// @vitest-environment jsdom
import { useEffect } from "react";
import { render, act, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  session: { access_token: "first", user: { id: "alice" } },
  setToken: vi.fn(),
  unmount: vi.fn(),
  consent: vi.fn(),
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
  api: { setToken: mocks.setToken },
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
  loadCondensedPlayback: vi.fn().mockResolvedValue("loaded"),
  resetCondensedPlayback: vi.fn(),
}));
vi.mock("../lib/appLang", () => ({
  loadAppLang: vi.fn().mockResolvedValue("loaded"),
  resetAppLang: vi.fn(),
}));
vi.mock("./ConsentScreen", () => ({ default: () => null }));
vi.mock("./LoginForm", () => ({ default: () => null }));
import AuthGate from "./AuthGate";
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
    expect(mocks.consent).toHaveBeenCalledTimes(1);
  },
);
