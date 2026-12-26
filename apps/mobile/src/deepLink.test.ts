import { expect, it, vi } from "vitest";
import { authCode, createAuthCallback, playerEpisodeId } from "./deepLink";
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

it("exchanges each callback code once across launch and open events", () => {
  const exchange = vi.fn();
  const handle = createAuthCallback(exchange);
  handle("savi://player?episode=fixture");
  handle("savi-qa://auth/callback?code=fixture_code");
  expect(exchange).not.toHaveBeenCalled();

  handle("savi://auth/callback?code=fixture_code");
  handle("savi://auth/callback?code=fixture_code");
  handle("savi://auth/callback?code=different_code");
  expect(exchange.mock.calls).toEqual([["fixture_code"], ["different_code"]]);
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
