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
import { analyticsEnabled, POSTHOG_PRIVACY_CONFIG } from "@savi/ui";

/** Whether this build talks to PostHog at all. Silent in development unless
 *  `VITE_POSTHOG_ENABLE_IN_DEV=1`, which `pnpm dev:local:* --db` sets. */
export const analyticsOn = analyticsEnabled(import.meta.env);

if (analyticsOn) {
  posthog.init(import.meta.env.VITE_POSTHOG_KEY!, {
    // URLs carry show/episode titles since every screen has one; autocapture
    // would send clicked text. Redact both — see lib/analyticsPrivacy.ts.
    ...POSTHOG_PRIVACY_CONFIG,
    before_send: (event) =>
      POSTHOG_PRIVACY_CONFIG.before_send(
        event,
        import.meta.env.VITE_POSTHOG_KEY,
      ),
    api_host: import.meta.env.VITE_POSTHOG_HOST,
    capture_exceptions: {
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      // Console lines are developer breadcrumbs and several carry episode ids.
      // Diagnostics reach PostHog as explicit events with reason CODES.
      capture_console_errors: false,
    },
    // Pageviews stay off: navigation is in-app history, not page loads. (The
    // webview DOES have meaningful URLs since 0.76.4 — every screen has one,
    // carrying titles — which `before_send` redacts to route templates.)
    capture_pageview: false,
  });

  // Attached to EVERY event from here on, including $exception and the
  // capture_* relays from the daemon.
  //
  // Without them an event says what happened and nothing about where, and the
  // first question asked of any spike has no answer: which release, and which
  // platform? A run of Windows-only capture failures was invisible here for
  // exactly that reason — `all_segments_lost` fired and nothing separated a
  // broken build from one odd machine.
  //
  // ARCH earns its place separately from platform. PostHog's autocapture reads
  // the user agent, which distinguishes Windows from macOS and says nothing at
  // all about arm64 versus x64 — and the bugs that cost the most here were
  // specific to Windows on Arm, a population the UA cannot even name.
  //
  // Values come from build-time constants (see vite.config.ts), so they are
  // known before the first event rather than after a round trip to the daemon.
  posthog.register({
    app_version: __SAVI_VERSION__,
    app_platform: __SAVI_PLATFORM__,
    app_arch: __SAVI_ARCH__,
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
 * the app" rather than like a bug. See docs/operations/observability.md.
 */
export function markInternalPreRelease(): void {
  if (!analyticsOn) return;
  posthog.setInternalOrTestUser();
}

export default posthog;
