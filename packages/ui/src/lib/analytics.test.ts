import { describe, expect, it } from "vitest";
import {
  analyticsEnabled,
  subscribeToAnalyticsEvents,
  trackAnalyticsEvent,
} from "./analytics";

describe("analyticsEnabled", () => {
  const keys = {
    VITE_POSTHOG_KEY: "phc_x",
    VITE_POSTHOG_HOST: "https://us.i.posthog.com",
  };

  it("stays silent in development", () => {
    // A debugging session can fire hundreds of events, into the same funnels
    // the real ones live in. Dev is off unless it asks.
    expect(analyticsEnabled({ ...keys, PROD: false })).toBe(false);
  });

  it("reports from a production build", () => {
    expect(analyticsEnabled({ ...keys, PROD: true })).toBe(true);
  });

  it("reports from dev when the run opts in", () => {
    // `pnpm dev:local:* --db` sets this — the run against the REAL database,
    // so its sessions are real study rather than scratch data. `dev:remote:*`
    // deliberately does not: its events would be indistinguishable from
    // genuine production usage.
    expect(
      analyticsEnabled({
        ...keys,
        PROD: false,
        VITE_POSTHOG_ENABLE_IN_DEV: "1",
      }),
    ).toBe(true);
  });

  it("is a no-op without credentials, never an error", () => {
    // The wizard's version THREW in dev when keys were missing, which makes
    // PostHog credentials a prerequisite for running the app at all.
    expect(analyticsEnabled({ PROD: true })).toBe(false);
    expect(analyticsEnabled({ PROD: true, VITE_POSTHOG_KEY: "phc_x" })).toBe(
      false,
    );
    expect(
      analyticsEnabled({ PROD: true, VITE_POSTHOG_HOST: "https://h" }),
    ).toBe(false);
    expect(analyticsEnabled({})).toBe(false);
  });

  it('treats any value other than "1" as off', () => {
    // An unset variable stringifies to "undefined" in some shells; "false"
    // must not read as true either.
    for (const v of ["", "0", "false", "undefined", "true"]) {
      expect(
        analyticsEnabled({
          ...keys,
          PROD: false,
          VITE_POSTHOG_ENABLE_IN_DEV: v,
        }),
      ).toBe(v === "1");
    }
  });
});

describe("the analytics seam", () => {
  it("delivers to subscribers and stops on unsubscribe", () => {
    const seen: string[] = [];
    const off = subscribeToAnalyticsEvents((e) => seen.push(e.event));
    trackAnalyticsEvent({ event: "a" });
    off();
    trackAnalyticsEvent({ event: "b" });
    expect(seen).toEqual(["a"]);
  });

  it("costs nothing when no host has subscribed", () => {
    // The desktop and web hosts both subscribe only when analytics are ON, so
    // in dev the views call into a seam with no listeners. That must be inert
    // rather than throwing.
    expect(() =>
      trackAnalyticsEvent({ event: "x", properties: { n: 1 } }),
    ).not.toThrow();
  });

  it("does not let one bad listener silence the rest", () => {
    // A vendor SDK that throws (a blocked request, a bad key) must not take
    // the app's other subscribers down with it.
    const seen: string[] = [];
    const offBad = subscribeToAnalyticsEvents(() => {
      throw new Error("vendor exploded");
    });
    const offGood = subscribeToAnalyticsEvents((e) => seen.push(e.event));
    // And it must not propagate either: this is called from inside a rating
    // submission and a clip fallback, so a throwing vendor would turn a
    // reporting failure into a product failure.
    expect(() => trackAnalyticsEvent({ event: "a" })).not.toThrow();
    offBad();
    offGood();
    expect(seen).toEqual(["a"]);
  });
});
