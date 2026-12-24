// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  daemonFetch: vi.fn(),
  localAvailable: true,
  cloudFetch: vi.fn(),
  getSettings: vi.fn(),
}));

vi.mock("./instances", () => ({
  daemonApi: {
    get hasBaseUrl() {
      return mocks.localAvailable;
    },
    token: "daemon-token",
    baseUrl: "http://127.0.0.1:4030",
    fetchRaw: mocks.daemonFetch,
  },
  api: {
    token: "cloud-token",
    baseUrl: "https://savi.example",
    fetchRaw: mocks.cloudFetch,
    getSettings: mocks.getSettings,
  },
}));

import {
  getAnkiKnowledgeStatus,
  refreshAnkiKnowledge,
  resetAnkiKnowledgeStatus,
} from "./ankiKnowledge";

beforeEach(() => {
  resetAnkiKnowledgeStatus();
  mocks.localAvailable = true;
  vi.clearAllMocks();
  mocks.getSettings.mockResolvedValue({
    settings: { saviRecordedHistoryComplete: { value: true } },
  });
});

it("reads Anki locally and uploads only the compact snapshot", async () => {
  const snapshot = {
    lang: "ja",
    observedAtMs: 1234,
    entries: [
      {
        text: "黙秘",
        method: "explicit expression",
        intervalDays: 60,
        suspended: false,
        reviewed: true,
      },
    ],
    truncated: false,
  };
  mocks.daemonFetch.mockResolvedValue(
    new Response(JSON.stringify(snapshot), { status: 200 }),
  );
  mocks.cloudFetch
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ available: false, lang: "ja" }), {
        status: 200,
      }),
    )
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ saved: 1 }), { status: 200 }),
    );

  await refreshAnkiKnowledge("ja", { force: true });

  expect(mocks.daemonFetch).toHaveBeenCalledWith(
    "http://127.0.0.1:4030/v2/anki/knowledge?lang=ja",
    { headers: { authorization: "Bearer daemon-token" } },
  );
  const [, request] = mocks.cloudFetch.mock.calls[1];
  expect(JSON.parse(request.body)).toEqual({
    lang: "ja",
    observedAtMs: 1234,
    entries: snapshot.entries,
  });
  expect(getAnkiKnowledgeStatus()).toMatchObject({
    state: "ready",
    lastUpdatedMs: 1234,
    entries: 1,
  });
});

it(
  "does not read or upload Anki until the learner enables the complete " +
    "baseline",
  async () => {
    mocks.getSettings.mockResolvedValue({ settings: {} });
    await refreshAnkiKnowledge("ja", { force: true });
    expect(mocks.daemonFetch).not.toHaveBeenCalled();
    expect(mocks.cloudFetch).not.toHaveBeenCalled();
    expect(getAnkiKnowledgeStatus()).toMatchObject({ state: "idle" });
  },
);

it("keeps the cloud snapshot visible when Anki is unavailable", async () => {
  mocks.cloudFetch.mockResolvedValue(
    new Response(
      JSON.stringify({
        available: true,
        lang: "ja",
        observedAtMs: 9876,
        entries: 2237,
      }),
      { status: 200 },
    ),
  );
  mocks.daemonFetch.mockResolvedValue(
    new Response(JSON.stringify({ error: "Anki unavailable" }), {
      status: 502,
    }),
  );

  await refreshAnkiKnowledge("ja", { force: true });

  expect(mocks.cloudFetch).toHaveBeenCalledWith(
    "https://savi.example/v2/watch-review/knowledge?lang=ja",
    { headers: { authorization: "Bearer cloud-token" } },
  );
  expect(getAnkiKnowledgeStatus()).toMatchObject({
    state: "unavailable",
    lastUpdatedMs: 9876,
    entries: 2237,
    note: "Open Anki to refresh your study evidence.",
  });
});

it(
  "shows previously synced Anki evidence on a phone without contacting a " +
    "daemon",
  async () => {
    mocks.localAvailable = false;
    mocks.cloudFetch.mockResolvedValue(
      Response.json({
        available: true,
        lang: "ja",
        observedAtMs: 9876,
        entries: 2237,
      }),
    );
    await refreshAnkiKnowledge("ja", { force: true });
    expect(mocks.daemonFetch).not.toHaveBeenCalled();
    expect(mocks.cloudFetch).toHaveBeenCalledTimes(1);
    expect(getAnkiKnowledgeStatus()).toMatchObject({
      state: "ready",
      lastUpdatedMs: 9876,
      entries: 2237,
    });
    expect(getAnkiKnowledgeStatus().note).toContain("computer");
  },
);

it(
  "does not read Anki or upload a recurring snapshot in Savi background " +
    "mode",
  async () => {
    mocks.getSettings.mockResolvedValue({
      settings: {
        saviBackgroundReview: { value: true },
        saviRecordedHistoryComplete: { value: true },
      },
    });
    await refreshAnkiKnowledge("ja", { force: true });
    expect(mocks.daemonFetch).not.toHaveBeenCalled();
    expect(mocks.cloudFetch).not.toHaveBeenCalled();
    expect(getAnkiKnowledgeStatus().note).toContain(
      "Recurring Anki sync is disabled",
    );
  },
);
