// @vitest-environment jsdom
import { beforeEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  cloud: vi.fn(),
  daemon: vi.fn(),
  token: "account-a",
}));
vi.mock("./instances", () => ({
  api: {
    get token() {
      return mocks.token;
    },
    baseUrl: "https://fixture.invalid",
    getSettings: async () => ({
      settings: { saviRecordedHistoryComplete: { value: true } },
    }),
    fetchRaw: mocks.cloud,
  },
  daemonApi: {
    hasBaseUrl: false,
    token: "",
    baseUrl: "",
    fetchRaw: mocks.daemon,
  },
}));
import {
  configureAnkiKnowledgeReader,
  refreshAnkiKnowledge,
  resetAnkiKnowledgeStatus,
  getAnkiKnowledgeStatus,
  startAnkiKnowledgeSync,
} from "./ankiKnowledge";
const snapshot = {
  lang: "ja",
  observedAtMs: 1234,
  entries: [
    {
      text: "雨",
      method: "explicit expression",
      intervalDays: 30,
      suspended: false,
      reviewed: true,
    },
  ],
};
beforeEach(() => {
  configureAnkiKnowledgeReader(null);
  resetAnkiKnowledgeStatus();
  vi.clearAllMocks();
  mocks.token = "account-a";
  mocks.cloud.mockImplementation((_url, init) =>
    Promise.resolve(
      Response.json(
        init?.method === "PUT"
          ? { saved: true }
          : { available: true, observedAtMs: 1000, entries: 8 },
      ),
    ),
  );
});
it(
  "automatic phone startup reads cloud status without requesting device " +
    "access",
  async () => {
    const read = vi.fn().mockResolvedValue(snapshot);
    configureAnkiKnowledgeReader({
      description: "Refresh from AnkiDroid.",
      read,
    });
    await refreshAnkiKnowledge("ja");
    expect(read).not.toHaveBeenCalled();
    expect(mocks.daemon).not.toHaveBeenCalled();
    expect(mocks.cloud).toHaveBeenCalledTimes(1);
    expect(getAnkiKnowledgeStatus().note).toContain("AnkiDroid");
  },
);
it(
  "explicit refresh reads the native source and uploads only its compact " +
    "snapshot",
  async () => {
    const read = vi.fn().mockResolvedValue(snapshot);
    configureAnkiKnowledgeReader({ description: "AnkiDroid", read });
    await refreshAnkiKnowledge("ja", { force: true });
    expect(read).toHaveBeenCalledWith("ja");
    expect(mocks.daemon).not.toHaveBeenCalled();
    const upload = mocks.cloud.mock.calls.find(
      ([, init]) => init?.method === "PUT",
    );
    expect(JSON.parse(upload![1].body)).toEqual(snapshot);
  },
);
it(
  "an account change while the native " + "reader runs prevents a late upload",
  async () => {
    let done!: (value: typeof snapshot) => void;
    const read = vi.fn(
      () => new Promise<typeof snapshot>((resolve) => (done = resolve)),
    );
    configureAnkiKnowledgeReader({ description: "AnkiDroid", read });
    const pending = refreshAnkiKnowledge("ja", { force: true });
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    mocks.token = "account-b";
    resetAnkiKnowledgeStatus();
    done(snapshot);
    await pending;
    expect(
      mocks.cloud.mock.calls.some(([, init]) => init?.method === "PUT"),
    ).toBe(false);
  },
);
it("denied device access preserves the previous cloud evidence", async () => {
  configureAnkiKnowledgeReader({
    description: "AnkiDroid",
    read: async () => {
      throw Error("AnkiDroid access was not granted");
    },
  });
  await refreshAnkiKnowledge("ja", { force: true });
  expect(getAnkiKnowledgeStatus()).toMatchObject({
    state: "error",
    entries: 8,
    lastUpdatedMs: 1000,
  });
  expect(
    mocks.cloud.mock.calls.some(([, init]) => init?.method === "PUT"),
  ).toBe(false);
});
it(
  "an older device snapshot cannot " + "replace newer cloud status in the UI",
  async () => {
    configureAnkiKnowledgeReader({
      description: "AnkiDroid",
      read: async () => snapshot,
    });
    mocks.cloud.mockImplementation((_url, init) =>
      Promise.resolve(
        Response.json(
          init?.method === "PUT"
            ? { saved: false, reason: "newer_snapshot_exists" }
            : { available: true, observedAtMs: 9000, entries: 25 },
        ),
      ),
    );
    await refreshAnkiKnowledge("ja", { force: true });
    expect(getAnkiKnowledgeStatus()).toMatchObject({
      state: "ready",
      lastUpdatedMs: 9000,
      entries: 25,
    });
  },
);

it("returning online does not request device access", async () => {
  const read = vi.fn().mockResolvedValue(snapshot);
  configureAnkiKnowledgeReader({ description: "AnkiDroid", read });
  const stop = startAnkiKnowledgeSync("ja");
  await refreshAnkiKnowledge("ja");
  window.dispatchEvent(new Event("online"));
  await Promise.resolve();
  stop();
  expect(read).not.toHaveBeenCalled();
});
it(
  "an account reset during cloud JSON parsing cannot publish the previous " +
    "account",
  async () => {
    let done!: (value: unknown) => void;
    const json = vi.fn(() => new Promise((resolve) => (done = resolve)));
    mocks.cloud.mockResolvedValue({ ok: true, json });
    const pending = refreshAnkiKnowledge("ja");
    await vi.waitFor(() => expect(json).toHaveBeenCalled());
    mocks.token = "account-b";
    resetAnkiKnowledgeStatus();
    done({ available: true, entries: 99, observedAtMs: 1000 });
    await pending;
    expect(getAnkiKnowledgeStatus()).toMatchObject({
      state: "idle",
      entries: 0,
      lastUpdatedMs: null,
    });
  },
);
