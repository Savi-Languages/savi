// PostHog binding for the DESKTOP host — the one the builders actually use,
// and the one the setup wizard did not wire, so nothing from a desktop session
// was reaching PostHog at all.
//
// Mirrors apps/web/src/posthog.ts deliberately rather than sharing code: the
// binding is ten lines, and `packages/ui` is a pure library that must not
// import a vendor SDK (each host would then ship it whether or not it wants
// one). The shared part — the decision — lives in the library as
// `analyticsEnabled`.

import posthog from "posthog-js";
import { analyticsEnabled } from "@savi/ui";

/** Whether this build talks to PostHog at all. Silent in development unless
 *  `VITE_POSTHOG_ENABLE_IN_DEV=1`, which `pnpm dev:local:* --db` sets. */
export const analyticsOn = analyticsEnabled(import.meta.env);

if (analyticsOn) {
  posthog.init(import.meta.env.VITE_POSTHOG_KEY!, {
    api_host: import.meta.env.VITE_POSTHOG_HOST,
    capture_exceptions: {
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      // Console lines are developer breadcrumbs and several carry episode ids.
      // Diagnostics reach PostHog as explicit events with reason CODES.
      capture_console_errors: false,
    },
    // The desktop webview has no meaningful URL — it is always the same local
    // document — so autocaptured pageviews would be one repeated meaningless
    // row. Navigation here is in-app state, reported as events if at all.
    capture_pageview: false,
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
    "savi: analytics off (dev build) — use `pnpm dev:local:* --db`, or prefix VITE_POSTHOG_ENABLE_IN_DEV=1",
  );
} else {
  console.log("savi: analytics off (no VITE_POSTHOG_KEY / VITE_POSTHOG_HOST)");
}

export default posthog;
