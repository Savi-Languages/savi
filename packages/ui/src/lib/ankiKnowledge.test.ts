// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  daemonFetch: vi.fn(),
  cloudFetch: vi.fn(),
  getSettings: vi.fn(),
}));

vi.mock("./instances", () => ({
  daemonApi: {
    hasBaseUrl: true,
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

import { getAnkiKnowledgeStatus, refreshAnkiKnowledge } from "./ankiKnowledge";

beforeEach(() => {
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
  mocks.cloudFetch.mockResolvedValue(
    new Response(JSON.stringify({ saved: 1 }), { status: 200 }),
  );

  await refreshAnkiKnowledge("ja", { force: true });

  expect(mocks.daemonFetch).toHaveBeenCalledWith(
    "http://127.0.0.1:4030/v2/anki/knowledge?lang=ja",
    { headers: { authorization: "Bearer daemon-token" } },
  );
  const [, request] = mocks.cloudFetch.mock.calls[0];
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

it("does not read or upload Anki until the learner enables the complete baseline", async () => {
  mocks.getSettings.mockResolvedValue({ settings: {} });
  await refreshAnkiKnowledge("ja", { force: true });
  expect(mocks.daemonFetch).not.toHaveBeenCalled();
  expect(mocks.cloudFetch).not.toHaveBeenCalled();
  expect(getAnkiKnowledgeStatus()).toMatchObject({ state: "idle" });
});
