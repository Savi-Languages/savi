import { afterEach, expect, it } from "vitest";
import { api, daemonApi } from "./instances";
import { studyApi } from "./studyApi";
afterEach(() => daemonApi.setBaseUrl(""));
it("uses the cloud on a phone without a daemon", () => {
  daemonApi.setBaseUrl("");
  expect(studyApi()).toBe(api);
});
it("preserves the explicitly configured desktop daemon", () => {
  daemonApi.setBaseUrl("http://127.0.0.1:4030");
  expect(studyApi()).toBe(daemonApi);
});
