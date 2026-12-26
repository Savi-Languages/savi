import { expect, it, vi } from "vitest";
import {
  authCode,
  createAuthCallback,
  listenForAppUrls,
  playerEpisodeId,
} from "./deepLink";
it("accepts only the fixed callback with a bounded code", () => {
  expect(authCode("savi://auth/callback?code=valid_code_123")).toBe(
    "valid_code_123",
  );
  for (const url of [
    "https://evil/auth/callback?code=valid_code",
    "savi://evil/callback?code=valid_code",
    "savi://auth/other?code=valid_code",
    "savi://auth:123/callback?code=valid_code",
    "savi://user@auth/callback?code=valid_code",
    "savi://auth/callback?code=valid_code&code=another_code",
    "savi://auth/callback#access_token=secret",
    "savi://auth/callback?code=short",
  ])
    expect(authCode(url)).toBeNull();
});

it("keeps listening for warm URLs when the launch lookup rejects", async () => {
  const remove = vi.fn(async () => {});
  const handle = vi.fn();
  let open!: (event: { url: string }) => void;
  const stop = listenForAppUrls(
    {
      async addListener(_event, receive) {
        open = receive;
        return { remove };
      },
      async getLaunchUrl() {
        throw new Error("Launch URL unavailable");
      },
    },
    handle,
  );

  await new Promise((resolve) => setTimeout(resolve, 0));
  open({ url: "savi://player?episode=fixture" });
  expect(handle).toHaveBeenCalledExactlyOnceWith(
    "savi://player?episode=fixture",
  );
  stop();
  open({ url: "savi://player?episode=stale" });
  await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
  expect(handle).toHaveBeenCalledOnce();
});

it("deduplicates callback codes across launch and open events", async () => {
  const exchange = vi.fn(async (_code: string) => {});
  const callback = createAuthCallback(exchange, async () => {}, vi.fn());
  expect(callback.handle("savi://player?episode=fixture")).toBeUndefined();
  expect(
    callback.handle("savi-qa://auth/callback?code=fixture_code"),
  ).toBeUndefined();

  const first = callback.handle("savi://auth/callback?code=fixture_code");
  expect(
    callback.handle("savi://auth/callback?code=fixture_code"),
  ).toBeUndefined();
  await first;
  await callback.handle("savi://auth/callback?code=different_code");
  expect(exchange.mock.calls).toEqual([["fixture_code"], ["different_code"]]);
});

it("accepts a fresh link after the first exchange fails", async () => {
  const exchange = vi.fn(async (_code: string) => {});
  exchange.mockRejectedValueOnce(new Error("Expired link"));
  const onError = vi.fn();
  const callback = createAuthCallback(exchange, async () => {}, onError);

  await callback.handle("savi://auth/callback?code=failed_code");
  expect(onError).toHaveBeenCalledOnce();
  expect(
    callback.handle("savi://auth/callback?code=failed_code"),
  ).toBeUndefined();
  await callback.handle("savi://auth/callback?code=fresh_code");
  expect(exchange.mock.calls).toEqual([["failed_code"], ["fresh_code"]]);
});

it("clears the session after an exchange pending at sign-out", async () => {
  let session: string | null = "previous";
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => (finish = resolve));
  const exchange = vi.fn(async (code: string) => {
    await pending;
    session = code;
  });
  const signOut = vi.fn(async () => {
    session = null;
  });
  const callback = createAuthCallback(exchange, signOut, vi.fn());

  const incoming = callback.handle("savi://auth/callback?code=pending_code");
  await Promise.resolve();
  expect(exchange).toHaveBeenCalledOnce();
  const leaving = callback.signOut();
  expect(callback.signOut()).toBe(leaving);
  expect(signOut).not.toHaveBeenCalled();
  expect(
    callback.handle("savi://auth/callback?code=another_code"),
  ).toBeUndefined();

  finish();
  await incoming;
  await leaving;
  expect(session).toBeNull();
  expect(signOut).toHaveBeenCalledOnce();
  await callback.handle("savi://auth/callback?code=later_code");
  expect(session).toBe("later_code");
});

it("accepts only a Savi player link with a usable episode id", () => {
  expect(
    playerEpisodeId("savi://player?episode=Tagusari%20Bros.%2FS01E02"),
  ).toBe("Tagusari Bros./S01E02");
  for (const url of [
    "savi://auth/callback?episode=one",
    "https://player?episode=one",
    "savi://player?episode=",
    "savi://player?episode=%00bad",
  ])
    expect(playerEpisodeId(url)).toBeNull();
});
