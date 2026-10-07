// PostHog binding for the WEB host. The desktop has its own
// (apps/desktop/src/posthog.ts) with the same shape — `packages/ui` stays free
// of any vendor SDK and only publishes events through its analytics seam.

import posthog from "posthog-js";
import { analyticsEnabled, POSTHOG_PRIVACY_CONFIG } from "@savi/ui";

/**
 * Whether this build talks to PostHog at all.
 *
 * Silent in development unless `VITE_POSTHOG_ENABLE_IN_DEV=1`, which
 * `pnpm dev:local:* --db` sets — the run that touches real data. No
 * keys means no-op rather than a crash: the setup wizard's version THREW in
 * dev when they were absent, which would have made PostHog credentials a
 * prerequisite for running the app.
 */
export const analyticsOn = analyticsEnabled(import.meta.env);

if (analyticsOn) {
  posthog.init(import.meta.env.VITE_POSTHOG_KEY!, {
    // URLs carry show/episode titles since every screen has one; autocapture
    // would send clicked text. Redact both — see lib/analyticsPrivacy.ts.
    ...POSTHOG_PRIVACY_CONFIG,
    api_host: import.meta.env.VITE_POSTHOG_HOST,
    capture_exceptions: {
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      // Our console lines are developer breadcrumbs, deliberately verbose, and
      // several carry episode ids. Diagnostics reach PostHog as explicit
      // events with reason CODES instead — see lib/analytics.ts.
      capture_console_errors: false,
    },
  });

  // Which deploy an event came from, on every event including $exception.
  // Platform and browser are the UA's to report and PostHog autocaptures them,
  // so unlike the desktop host this needs only the version — a desktop
  // bundle's architecture is the part no user agent can see.
  posthog.register({ app_version: __SAVI_VERSION__ });
}

// One line at startup saying whether this build reports, and where to.
//
// Otherwise the only way to answer "is analytics actually on?" is the Network
// tab — the same friction that made the clip diagnostics unreachable for two
// rounds. Says nothing secret: the host is public and the key is already in
// the bundle.
if (analyticsOn) {
  console.log(`savi: analytics ON -> ${import.meta.env.VITE_POSTHOG_HOST}`);
} else if (
  import.meta.env.VITE_POSTHOG_KEY &&
  import.meta.env.VITE_POSTHOG_HOST
) {
  console.log(
    "savi: analytics off (dev build) — use `pnpm dev:local:* --db`, or " +
      "prefix VITE_POSTHOG_ENABLE_IN_DEV=1",
  );
} else {
  console.log("savi: analytics off (no VITE_POSTHOG_KEY / VITE_POSTHOG_HOST)");
}

/**
 * TEMPORARY (pre-release): mark EVERY identified user as internal/test.
 *
 * Before publication the entire user base is the two builders and whoever they
 * hand a build to, so every session is a test session. Tagging them puts them
 * in PostHog's built-in "Internal/Test Users" cohort, which the project's
 * "filter out internal and test users" setting excludes from insights and
 * dashboards — while leaving events, session replays and $exception reports
 * fully visible, which is exactly what dogfooding needs.
 *
 * Doing it here rather than by listing account ids in the PostHog UI means a
 * new tester is covered the moment they sign in, with nothing to remember.
 *
 * REMOVE AT LAUNCH — SV-42. Left in, it would tag every real user as internal
 * and every insight would read zero, a failure that looks like "nobody uses
 * the app" rather than like a bug. See docs/observability.md.
 */
export function markInternalPreRelease(): void {
  if (!analyticsOn) return;
  posthog.setInternalOrTestUser();
}

export default posthog;
