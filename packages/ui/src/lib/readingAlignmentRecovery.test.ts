import { afterEach, expect, it, vi } from "vitest";
import { api, daemonApi } from "./instances";
import {
  resumeReadingAlignment,
  startReadingAlignment,
} from "./readingLocalTools";
import { readingSample } from "./readingSample";

afterEach(() => vi.restoreAllMocks());
const id = "11111111-1111-4111-8111-111111111111";
const audio = () => new File([new Uint8Array([1, 2])], "audio.wav");
const response = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status });
function fetchMock() {
  vi.spyOn(api, "token", "get").mockReturnValue("dev:a");
  vi.spyOn(daemonApi, "hasBaseUrl", "get").mockReturnValue(true);
  return vi.spyOn(daemonApi, "fetchRaw");
}
it(
  "restarts a missing job using its " + "saved identity and original files",
  async () => {
    const fetch = fetchMock()
      .mockResolvedValueOnce(
        response({ error: "Alignment job not found" }, 404),
      )
      .mockResolvedValueOnce(
        response({ state: "running", message: "Started" }),
      );
    expect(
      await resumeReadingAlignment(id, readingSample(), audio(), "tiny"),
    ).toMatchObject({ state: "running" });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][0]).toContain(`/align/${id}`);
    const request = fetch.mock.calls[1][1]!;
    expect(request.method).toBe("POST");
    expect(JSON.parse(request.body as string)).toMatchObject({
      id,
      audioBase64: "AQI=",
      sentences: readingSample().sentences.map((s) => s.text),
    });
  },
);
it.each(["running", "done", "failed"])(
  "resumes an existing %s job without another upload",
  async (state) => {
    const fetch = fetchMock().mockResolvedValue(
      response({ state, message: "Saved job" }),
    );
    expect(
      await resumeReadingAlignment(id, readingSample(), audio(), "tiny"),
    ).toMatchObject({ state });
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);
it.each([401, 403, 429, 500, 503])(
  "does not restart after status %s",
  async (status) => {
    const fetch = fetchMock().mockResolvedValue(
      response({ error: "Unavailable" }, status),
    );
    await expect(
      resumeReadingAlignment(id, readingSample(), audio(), "tiny"),
    ).rejects.toThrow("Unavailable");
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);
it("preserves an uncertain job when its status cannot be reached", async () => {
  const fetch = fetchMock().mockRejectedValue(
    new TypeError("Network unavailable"),
  );
  await expect(
    resumeReadingAlignment(id, readingSample(), audio(), "tiny"),
  ).rejects.toThrow("Network unavailable");
  expect(fetch).toHaveBeenCalledTimes(1);
});
it(
  "does not restart after the learner " + "pauses while status is loading",
  async () => {
    const controller = new AbortController();
    const fetch = fetchMock().mockImplementation(async () => {
      controller.abort();
      return response({ error: "Missing" }, 404);
    });
    await expect(
      resumeReadingAlignment(
        id,
        readingSample(),
        audio(),
        "tiny",
        controller.signal,
      ),
    ).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it("never sends the previous account's file after switching", async () => {
  const fetch = fetchMock().mockResolvedValue(response({ state: "running" }));
  const token = vi.spyOn(api, "token", "get").mockReturnValue("dev:a");
  const file = audio();
  vi.spyOn(file, "arrayBuffer").mockImplementation(async () => {
    token.mockReturnValue("dev:b");
    return new ArrayBuffer(1);
  });
  await expect(
    startReadingAlignment(id, readingSample(), file, "tiny"),
  ).rejects.toThrow(/account changed/i);
  expect(fetch).not.toHaveBeenCalled();
});

it("aborting a pending file read prevents alignment upload", async () => {
  const fetch = fetchMock();
  const controller = new AbortController();
  const file = audio();
  vi.spyOn(file, "arrayBuffer").mockImplementation(async () => {
    controller.abort();
    return new ArrayBuffer(1);
  });
  await expect(
    startReadingAlignment(id, readingSample(), file, "tiny", controller.signal),
  ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});
