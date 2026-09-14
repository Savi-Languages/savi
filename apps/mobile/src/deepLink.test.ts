import { expect, it } from "vitest";
import { authCode } from "./deepLink";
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
