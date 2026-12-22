// PostHog binding for the WEB host. The desktop has its own
// (apps/desktop/src/posthog.ts) with the same shape — `packages/ui` stays free
// of any vendor SDK and only publishes events through its analytics seam.

import posthog from "posthog-js";
import {
  analyticsEnabled,
  POSTHOG_PRIVACY_CONFIG,
  subscribeToAnalyticsEvents,
  type AnalyticsEnv,
} from "@savi/ui";

type Transport = {
  disable_compression?: boolean;
  request_batching?: boolean;
  opt_out_useragent_filter?: boolean;
};

export function startWebAnalytics(env: AnalyticsEnv, transport: Transport = {}) {
  const key = env.VITE_POSTHOG_KEY?.trim();
  const host = env.VITE_POSTHOG_HOST?.trim();
  if (!key || !host) {
    console.log("savi: analytics off (no VITE_POSTHOG_KEY / VITE_POSTHOG_HOST)");
    return null;
  }
  if (!analyticsEnabled(env)) {
    console.log("savi: analytics off (dev build)");
    return null;
  }

  posthog.init(key, {
    ...POSTHOG_PRIVACY_CONFIG,
    ...transport,
    api_host: host,
    // Exceptions can contain arbitrary study text.
    capture_exceptions: false,
  });
  posthog.register({ app_version: __SAVI_VERSION__ });
  console.log("savi: analytics ON -> " + host);

  return {
    identify(userId: string) {
      posthog.identify(userId);
      markInternalPreRelease();
    },
    subscribe() {
      return subscribeToAnalyticsEvents(({ event, properties }) =>
        posthog.capture(event, properties),
      );
    },
    reset() {
      posthog.reset();
    },
  };
}

// SV-42: remove the pre-release internal cohort tag at launch.
function markInternalPreRelease() {
  posthog.setInternalOrTestUser();
}
