// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api, drainSoon, queue } from "../../lib/instances";
import { guardAccount } from "../../lib/accountSubject";
import { flip, startSession } from "../../lib/reviewSession";
import { useReviewRatings } from "./useReviewRatings";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.setBaseUrl("");
  api.setToken("");
});

it("queues a held grade under its original server", async () => {
  api.setBaseUrl("https://one.example.test");
  api.setToken("dev:reader");
  const scope = queue.currentScope();
  const enqueue = vi.spyOn(queue, "enqueue").mockResolvedValue({} as never);
  const drain = vi
    .spyOn(queue, "drain")
    .mockResolvedValue({ posted: 0, remaining: 0 });
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const { result } = renderHook(() =>
    useReviewRatings({
      lang: "ja",
      setPhase: vi.fn(),
      cancelAudio: vi.fn(),
      forecast: { current: undefined },
      checkOwner: guardAccount(api),
    }),
  );
  const session = startSession([
    {
      lemma: "雨",
      direction: "comprehension",
      urgency: 1,
      senses: [
        {
          senseKey: "precipitation",
          gloss: "rain",
          generated: false,
          urgency: 1,
          retrievability: 0.5,
        },
      ],
    },
  ]);
  act(() => result.current.applyRate(flip({ ...session, offline: true }), 3));
  expect(enqueue).not.toHaveBeenCalled();
  api.setBaseUrl("https://two.example.test");
  act(() => result.current.flushPending());
  await waitFor(() => expect(enqueue).toHaveBeenCalledOnce());
  expect(enqueue.mock.calls[0][2]).toMatchObject({ owner: "reader", scope });
  expect(drain).not.toHaveBeenCalled();
});

it("does not start a background drain offline and retries online", () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const drain = vi
    .spyOn(queue, "drain")
    .mockResolvedValue({ posted: 0, remaining: 0 });
  drainSoon();
  expect(drain).not.toHaveBeenCalled();
  online.mockReturnValue(true);
  drainSoon();
  expect(drain).toHaveBeenCalledOnce();
});
