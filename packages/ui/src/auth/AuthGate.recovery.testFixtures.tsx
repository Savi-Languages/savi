import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import AuthGate from "./AuthGate";
import { resetCaptureConsent } from "../lib/captureConsent";

const mocks = vi.hoisted(() => ({
  session: { access_token: "first", user: { id: "alice" } } as {
    access_token: string;
    user: { id: string };
  } | null,
  settings: vi.fn(),
  startup: null as string | null,
  pending: vi.fn(),
  delay: vi.fn(),
  reconnect: vi.fn(),
  audio: vi.fn(),
  setToken: vi.fn(),
  signOut: vi.fn(),
  lang: vi.fn(),
  condensed: vi.fn(),
  resetAudio: vi.fn(),
  resetLang: vi.fn(),
  resetCondensed: vi.fn(),
}));
vi.mock("./useSession", () => ({
  useSession: () => ({
    session: mocks.session,
    ready: true,
    error: mocks.startup,
    retry: vi.fn(),
  }),
}));
vi.mock("../lib/accountProgress", () => ({
  onProgressSync: () => () => {},
  pendingProgress: mocks.pending,
  syncAccountProgress: vi.fn(),
}));
vi.mock("../lib/instances", () => ({
  api: {
    get token() {
      return mocks.session ? "dev:" + mocks.session.user.id : "";
    },
    getSettings: mocks.settings,
    setToken: mocks.setToken,
    settingsRetryDelay: mocks.delay,
    retrySettingsConnection: mocks.reconnect,
  },
  drive: { clearToken: vi.fn() },
  positions: { setUser: vi.fn() },
}));
vi.mock("../lib/audioSyncSettings", () => ({
  loadAudioSync: mocks.audio,
  resetAudioSync: mocks.resetAudio,
}));
vi.mock("../lib/condensedPlayback", () => ({
  playbackChoice: () => 0,
  loadCondensedPlayback: mocks.condensed,
  resetCondensedPlayback: mocks.resetCondensed,
}));
vi.mock("../lib/appLang", () => ({
  languageChoice: () => 0,
  loadAppLang: mocks.lang,
  resetAppLang: mocks.resetLang,
}));
vi.mock("../lib/transcriptSyncSettings", () => ({
  loadTranscriptSync: vi.fn(),
  resetTranscriptSync: vi.fn(),
}));
vi.mock("../lib/wordToolsPreference", () => ({
  loadWordToolsPreference: vi.fn(),
  resetWordToolsPreference: vi.fn(),
}));
vi.mock("./ConsentScreen", () => ({ default: () => <p>Consent required</p> }));
vi.mock("./LoginForm", () => ({ default: () => <p>Sign in</p> }));
const accepted = {
  settings: { captureConsent: { value: { acceptedAtMs: 1, version: 1 } } },
};
const props = {
  client: { auth: { signOut: mocks.signOut } } as never,
  signedIn: (_session: unknown, signOut: () => void) => (
    <div>
      <p>Library and upload loop</p>
      <button onClick={signOut}>Sign out</button>
    </div>
  ),
};
async function mount() {
  const view = render(<AuthGate {...props} />);
  await act(async () => {});
  return view;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  mocks.session = { access_token: "first", user: { id: "alice" } };
  mocks.startup = null;
  mocks.pending.mockResolvedValue({
    activity: 2,
    reading: 1,
    listening: 0,
    deviceOnly: 0,
  });
  mocks.settings.mockRejectedValue(new Error("offline"));
  mocks.delay.mockReturnValue(0);
  mocks.audio.mockResolvedValue("loaded");
  mocks.lang.mockResolvedValue("loaded");
  mocks.condensed.mockResolvedValue("loaded");
  resetCaptureConsent();
});
afterEach(() => {
  cleanup();
  resetCaptureConsent();
  vi.useRealTimers();
});

export { mount, mocks, accepted, props };
