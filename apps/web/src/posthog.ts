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

export function startWebAnalytics(
  env: AnalyticsEnv,
  transport: Transport = {},
) {
  const key = env.VITE_POSTHOG_KEY?.trim();
  const host = env.VITE_POSTHOG_HOST?.trim();
  if (!key || !host) {
    console.log(
      "savi: analytics off (no VITE_POSTHOG_KEY / VITE_POSTHOG_HOST)",
    );
    return null;
  }
  if (!analyticsEnabled(env)) {
    console.log("savi: analytics off (dev build)");
    return null;
  }

  let activeUserId: string | undefined;
  const persistedUserId = () => posthog.get_property("$user_id");
  const versionProperties = { app_version: __SAVI_VERSION__ };

  function reset() {
    activeUserId = undefined;
    posthog.reset();
    posthog.register(versionProperties);
  }

  function clearIdentity() {
    if (persistedUserId()) reset();
  }

  posthog.init(key, {
    ...POSTHOG_PRIVACY_CONFIG,
    ...transport,
    api_host: host,
    before_send(event) {
      // The SDK can retain an ID after the app session ends.
      const sdkUserId = persistedUserId();
      if (sdkUserId && sdkUserId !== activeUserId) return null;
      return POSTHOG_PRIVACY_CONFIG.before_send(event, key);
    },
    // Exceptions can contain arbitrary study text.
    capture_exceptions: false,
  });
  posthog.register(versionProperties);
  console.log("savi: analytics ON -> " + host);

  return {
    identify(userId: string) {
      const sdkUserId = persistedUserId();
      if (sdkUserId && sdkUserId !== userId) reset();
      activeUserId = userId;
      if (sdkUserId === userId) return;
      posthog.identify(userId);
      markInternalPreRelease();
    },
    subscribe() {
      return subscribeToAnalyticsEvents(({ event, properties }) =>
        posthog.capture(event, properties),
      );
    },
    reset,
    clearIdentity,
    releaseIdentity() {
      activeUserId = undefined;
      // Block stale captures immediately and let React replay the effect before
      // discarding a valid SDK identity.
      queueMicrotask(() => {
        if (!activeUserId) clearIdentity();
      });
    },
  };
}

// SV-42: remove the pre-release internal cohort tag at launch.
function markInternalPreRelease() {
  posthog.setInternalOrTestUser();
}
