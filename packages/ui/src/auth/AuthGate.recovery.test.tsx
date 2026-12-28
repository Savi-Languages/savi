// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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

import { ApiClient } from "../lib/api";
import AuthGate from "./AuthGate";
import { resetCaptureConsent } from "../lib/captureConsent";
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

it(
  "recovers a failed boot automatically " + "and reloads sync preferences",
  async () => {
    await mount();
    expect(screen.getByRole("alert").textContent).toContain("settings");
    expect(screen.queryByText("Library and upload loop")).toBeNull();
    mocks.settings.mockResolvedValue(accepted);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(screen.getByText("Library and upload loop")).toBeTruthy();
    expect(mocks.audio).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(mocks.settings).toHaveBeenCalledTimes(2);
  },
);

it(
  "blocks background I/O and retries " + "when audio-sync settings alone fail",
  async () => {
    mocks.settings.mockResolvedValue(accepted);
    mocks.audio.mockResolvedValueOnce("failed").mockResolvedValue("loaded");
    await mount();
    expect(screen.getByRole("alert").textContent).toContain("settings");
    expect(screen.queryByText("Library and upload loop")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(mocks.audio).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Library and upload loop")).toBeTruthy();
  },
);

it("backs off repeated failures rather than hammering settings", async () => {
  await mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(mocks.settings).toHaveBeenCalledTimes(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(9_999);
  });
  expect(mocks.settings).toHaveBeenCalledTimes(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(mocks.settings).toHaveBeenCalledTimes(3);
});

it("retries immediately on reconnect and coalesces wake events", async () => {
  await mount();
  let resolve!: (value: typeof accepted) => void;
  mocks.settings.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  await act(async () => {
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(mocks.settings).toHaveBeenCalledTimes(2);
  expect(
    screen.getByRole("button", { name: /retrying/i }).hasAttribute("disabled"),
  ).toBe(true);
  await act(async () => {
    resolve(accepted);
  });
  expect(screen.getByText("Library and upload loop")).toBeTruthy();
});

it("ignores late reconnects at Welcome and retries on return", async () => {
  await mount();
  let finish!: (settings: typeof accepted) => void;
  mocks.settings.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
  fireEvent.click(screen.getByRole("button", { name: "Back to welcome" }));
  await act(async () => finish(accepted));
  await act(async () => {
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(60000);
  });
  expect(screen.getByText("Try a Japanese story")).toBeTruthy();
  expect(screen.queryByText("Library and upload loop")).toBeNull();
  expect(mocks.settings).toHaveBeenCalledTimes(2);
  mocks.settings.mockResolvedValue(accepted);
  fireEvent.click(
    screen.getByRole("button", { name: "Reconnect to this account" }),
  );
  await act(async () => {});
  expect(screen.getByText("Library and upload loop")).toBeTruthy();
});

it("offers a distinct manual retry without requiring sign-out", async () => {
  await mount();
  mocks.settings.mockResolvedValue(accepted);
  fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
  await act(async () => {});
  expect(screen.getByText("Library and upload loop")).toBeTruthy();
  expect(mocks.signOut).not.toHaveBeenCalled();
});

it(
  "a refreshed token recovers an error " + "without waiting for the timer",
  async () => {
    const view = await mount();
    mocks.settings.mockResolvedValue(accepted);
    await act(async () => {
      mocks.session = { access_token: "fresh", user: { id: "alice" } };
      view.rerender(<AuthGate {...props} />);
    });
    expect(mocks.setToken).toHaveBeenLastCalledWith("fresh");
    expect(screen.getByText("Library and upload loop")).toBeTruthy();
  },
);

it("never bypasses missing consent after recovery", async () => {
  await mount();
  mocks.settings.mockResolvedValue({ settings: {} });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(screen.getByText("Consent required")).toBeTruthy();
  expect(screen.queryByText("Library and upload loop")).toBeNull();
});

it("cancels retries and ignores in-flight results on sign-out", async () => {
  const view = await mount();
  mocks.resetAudio.mockClear();
  mocks.resetLang.mockClear();
  mocks.resetCondensed.mockClear();
  let resolve!: (value: typeof accepted) => void;
  mocks.settings.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  await act(async () => {
    mocks.session = null;
    view.rerender(<AuthGate {...props} />);
  });
  await act(async () => {
    resolve(accepted);
    await vi.advanceTimersByTimeAsync(120_000);
  });
  expect(screen.getByText("Sign in")).toBeTruthy();
  expect(mocks.settings).toHaveBeenCalledTimes(2);
  expect(mocks.resetAudio).toHaveBeenCalledTimes(1);
  expect(mocks.resetLang).toHaveBeenCalledTimes(1);
  expect(mocks.resetLang).toHaveBeenCalledWith("", undefined);
  expect(mocks.resetCondensed).toHaveBeenCalledTimes(1);
});

it("cleans up timers and listeners on unmount", async () => {
  const view = await mount();
  view.unmount();
  await act(async () => {
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(120_000);
  });
  expect(mocks.settings).toHaveBeenCalledTimes(1);
});

it("does not retry offline, then resumes on a real reconnect", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    await mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(mocks.settings).toHaveBeenCalledTimes(1);
    online.mockReturnValue(true);
    mocks.settings.mockResolvedValue(accepted);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(screen.getByText("Library and upload loop")).toBeTruthy();
  } finally {
    online.mockRestore();
  }
});

it(
  "cannot apply the previous account's " +
    "in-flight recovery to a new account",
  async () => {
    const view = await mount();
    let resolve!: (value: typeof accepted) => void;
    mocks.settings.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    mocks.settings.mockResolvedValue({ settings: {} });
    await act(async () => {
      mocks.session = { access_token: "bob", user: { id: "bob" } };
      view.rerender(<AuthGate {...props} />);
    });
    await act(async () => {
      resolve(accepted);
    });
    expect(screen.getByText("Consent required")).toBeTruthy();
    expect(screen.queryByText("Library and upload loop")).toBeNull();
  },
);

it(
  "keeps the mounted player on a failed same-account refresh and recovers " +
    "in background",
  async () => {
    mocks.settings.mockResolvedValue(accepted);
    const view = await mount();
    const player = screen.getByText("Library and upload loop");
    mocks.audio.mockResolvedValueOnce("failed").mockResolvedValue("loaded");
    await act(async () => {
      mocks.session = { access_token: "refresh", user: { id: "alice" } };
      view.rerender(<AuthGate {...props} />);
    });
    expect(screen.getByText("Library and upload loop")).toBe(player);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(mocks.audio).toHaveBeenCalledTimes(3);
    expect(screen.getByText("Library and upload loop")).toBe(player);
  },
);

it(
  "selects the matching language cache on boot and on account " + "transition",
  async () => {
    mocks.settings.mockResolvedValue(accepted);
    const view = await mount();
    expect(mocks.resetLang).toHaveBeenLastCalledWith("alice", undefined);
    await act(async () => {
      mocks.session = { access_token: "bob", user: { id: "bob" } };
      view.rerender(<AuthGate {...props} />);
    });
    expect(mocks.resetLang).toHaveBeenCalledTimes(2);
  },
);

it.each(["lang", "condensed", "audio"] as const)(
  "retries a failed or superseded %s boot load",
  async (kind) => {
    mocks.settings.mockResolvedValue(accepted);
    mocks[kind]
      .mockResolvedValueOnce(kind === "audio" ? "stale" : "failed")
      .mockResolvedValue("loaded");
    await mount();
    expect(screen.getByRole("alert").textContent).toContain("settings");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(screen.getByText("Library and upload loop")).toBeTruthy();
  },
);

it(
  "holds the login form while " + "desktop sync is stopping after sign-out",
  async () => {
    mocks.session = null;
    const view = render(<AuthGate {...props} signInPaused />);
    await act(async () => {});
    expect(screen.getByRole("status").textContent).toMatch(
      /stopping desktop sync/i,
    );
    expect(screen.queryByText("Sign in")).toBeNull();
    view.rerender(<AuthGate {...props} />);
    expect(screen.getByText("Sign in")).toBeTruthy();
  },
);

it(
  "holds a direct replacement " + "account until desktop sync has stopped",
  async () => {
    mocks.settings.mockResolvedValue(accepted);
    const view = await mount();
    expect(screen.getByText("Library and upload loop")).toBeTruthy();
    mocks.session = { access_token: "second", user: { id: "bob" } };
    view.rerender(<AuthGate {...props} signInPaused />);
    await act(async () => {});
    expect(screen.queryByText("Library and upload loop")).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(
      /stopping desktop sync/i,
    );
    view.rerender(<AuthGate {...props} />);
    expect(screen.getByText("Library and upload loop")).toBeTruthy();
  },
);

it(
  "waits for desktop sync to stop " + "before signing out and can retry",
  async () => {
    mocks.settings.mockResolvedValue(accepted);
    let finish!: (cleared: boolean) => void;
    const beforeSignOut = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce(true);
    render(<AuthGate {...props} beforeSignOut={beforeSignOut} />);
    await act(async () => {});
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Sign out" })),
    );
    expect(mocks.signOut).not.toHaveBeenCalled();
    await act(async () => finish(false));
    expect(mocks.signOut).not.toHaveBeenCalled();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Retry sign out" })),
    );
    expect(mocks.signOut).toHaveBeenCalledOnce();
  },
);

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

it.each(["manual", "online", "timer"])(
  "reaches the recovered settings transport on %s retry",
  async (trigger) => {
    const fetchFn = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(new Response(JSON.stringify(accepted)));
    const client = new ApiClient({
      fetchFn,
      defaultOrigin: "https://example.invalid",
    });
    mocks.settings.mockImplementation(() => client.getSettings());
    mocks.audio.mockImplementation(async () =>
      client.getSettings().then(
        () => "loaded",
        () => "failed",
      ),
    );
    mocks.delay.mockImplementation(() => client.settingsRetryDelay());
    mocks.reconnect.mockImplementation(() => client.retrySettingsConnection());
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    try {
      await mount();
      expect(fetchFn).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
        if (trigger === "manual")
          fireEvent.click(screen.getByRole("button", { name: /retry now/i }));
        else if (trigger === "online")
          window.dispatchEvent(new Event("online"));
        else await vi.advanceTimersByTimeAsync(4500);
      });
      expect(fetchFn).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Library and upload loop")).toBeTruthy();
    } finally {
      random.mockRestore();
    }
  },
);
it.each([401, 429, 503])(
  "keeps HTTP %i cooldowns on manual retry and reconnect",
  async (status) => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("{}", {
          status,
          headers: status === 401 ? {} : { "Retry-After": "45" },
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify(accepted)));
    const client = new ApiClient({
      fetchFn,
      defaultOrigin: "https://example.invalid",
    });
    mocks.settings.mockImplementation(() => client.getSettings());
    mocks.delay.mockImplementation(() => client.settingsRetryDelay());
    mocks.reconnect.mockImplementation(() => client.retrySettingsConnection());
    await mount();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /retry now/i }));
    });
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(status === 401 ? 29999 : 44999);
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Library and upload loop")).toBeTruthy();
  },
);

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
