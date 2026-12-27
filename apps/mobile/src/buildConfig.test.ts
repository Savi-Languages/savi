import { expect, it } from "vitest";
import { validateMobileBuildConfig } from "./buildConfig";
const configured = {
  VITE_SUPABASE_URL: "https://auth.example.test",
  VITE_SUPABASE_ANON_KEY: "public-test-key",
  VITE_SAVI_API_URL: "https://savi-languages-prod.web.app",
};
it.each(Object.keys(configured))(
  "refuses an unusable normal bundle missing %s",
  (key) => {
    expect(() =>
      validateMobileBuildConfig({ ...configured, [key]: " " }),
    ).toThrow(key);
  },
);
it("returns the configured origin for ordinary builds", () => {
  expect(validateMobileBuildConfig(configured)).toBe(
    "https://savi-languages-prod.web.app",
  );
});

it("defaults QA to the Savi origin without requiring account config", () => {
  expect(validateMobileBuildConfig({ VITE_SAVI_MOBILE_QA: "1" })).toBe(
    "https://savi.tianxiaocao.com",
  );
  expect(
    validateMobileBuildConfig({
      VITE_SAVI_MOBILE_QA: "1",
      VITE_SAVI_API_URL: configured.VITE_SAVI_API_URL + "/",
    }),
  ).toBe(configured.VITE_SAVI_API_URL);
});

it.each([
  "/",
  "http://savi.tianxiaocao.com",
  "https://savi.tianxiaocao.com.example.test",
  "https://savi.tianxiaocao.com@api.example.test",
  "https://savi.tianxiaocao.com:8443",
  "https://savi.tianxiaocao.com/v2",
])("rejects unapproved origin %s in normal and QA builds", (url) => {
  for (const qa of ["0", "1"]) {
    expect(() =>
      validateMobileBuildConfig({
        ...configured,
        VITE_SAVI_MOBILE_QA: qa,
        VITE_SAVI_API_URL: url,
      }),
    ).toThrow("VITE_SAVI_API_URL");
  }
});
