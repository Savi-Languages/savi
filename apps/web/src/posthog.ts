// PostHog binding for the WEB host. The desktop has its own
// (apps/desktop/src/posthog.ts) with the same shape — `packages/ui` stays free
// of any vendor SDK and only publishes events through its analytics seam.

import posthog from "posthog-js";
import { analyticsEnabled } from "@savi/ui";

/**
 * Whether this build talks to PostHog at all.
 *
 * Silent in development unless `VITE_POSTHOG_ENABLE_IN_DEV=1` (which
 * `pnpm dev:remote:web` sets, since that runs against the deployed cloud). No
 * keys means no-op rather than a crash: the setup wizard's version THREW in
 * dev when they were absent, which would have made PostHog credentials a
 * prerequisite for running the app.
 */
export const analyticsOn = analyticsEnabled(import.meta.env);

if (analyticsOn) {
  posthog.init(import.meta.env.VITE_POSTHOG_KEY!, {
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
}

// One line at startup saying whether this build reports, and where to.
//
// Otherwise the only way to answer "is analytics actually on?" is the Network
// tab — the same friction that made the clip diagnostics unreachable for two
// rounds. Says nothing secret: the host is public and the key is already in
// the bundle.
if (analyticsOn) {
  console.log(`savi: analytics ON -> ${import.meta.env.VITE_POSTHOG_HOST}`);
} else if (import.meta.env.VITE_POSTHOG_KEY && import.meta.env.VITE_POSTHOG_HOST) {
  console.log(
    "savi: analytics off (dev build) — use `pnpm dev:remote:*`, or prefix VITE_POSTHOG_ENABLE_IN_DEV=1",
  );
} else {
  console.log("savi: analytics off (no VITE_POSTHOG_KEY / VITE_POSTHOG_HOST)");
}

export default posthog;
