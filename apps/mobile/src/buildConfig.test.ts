import { expect, it } from "vitest";
import { validateMobileBuildConfig } from "./buildConfig";
const configured = {
  VITE_SUPABASE_URL: "https://auth.example.test",
  VITE_SUPABASE_ANON_KEY: "public-test-key",
  VITE_SAVI_API_URL: "https://savi.tianxiaocao.com",
};
it.each(Object.keys(configured))(
  "refuses an unusable normal bundle missing %s",
  (key) => {
    expect(() =>
      validateMobileBuildConfig({ ...configured, [key]: " " }),
    ).toThrow(key);
  },
);
it("accepts configured ordinary builds", () =>
  expect(() => validateMobileBuildConfig(configured)).not.toThrow());
it("accepts an equivalent origin with a trailing slash", () =>
  expect(() =>
    validateMobileBuildConfig({
      ...configured,
      VITE_SAVI_API_URL: "https://SAVI.TIANXIAOCAO.COM:443/",
    }),
  ).not.toThrow());
it("rejects a cloud override the installed app would ignore", () => {
  expect(() =>
    validateMobileBuildConfig({
      ...configured,
      VITE_SAVI_API_URL: "https://staging.example.test",
    }),
  ).toThrow(/VITE_SAVI_API_URL/);
});
it("allows the explicitly isolated QA build without account config", () =>
  expect(() =>
    validateMobileBuildConfig({ VITE_SAVI_MOBILE_QA: "1" }),
  ).not.toThrow());
