import { expect, it } from "vitest";
import { authCode, playerEpisodeId } from "./deepLink";
it("accepts only the fixed callback with a bounded code", () => {
  expect(authCode("savi://auth/callback?code=valid_code_123")).toBe(
    "valid_code_123",
  );
  for (const url of [
    "https://evil/auth/callback?code=valid_code",
    "savi://evil/callback?code=valid_code",
    "savi://auth/other?code=valid_code",
    "savi://auth/callback#access_token=secret",
    "savi://auth/callback?code=short",
  ])
    expect(authCode(url)).toBeNull();
});

it("accepts only a Savi player link with a usable episode id", () => {
  expect(playerEpisodeId("savi://player?episode=Tagusari%20Bros.%2FS01E02")).toBe(
    "Tagusari Bros./S01E02",
  );
  for (const url of [
    "savi://auth/callback?episode=one",
    "https://player?episode=one",
    "savi://player?episode=",
    "savi://player?episode=%00bad",
  ])
    expect(playerEpisodeId(url)).toBeNull();
});
