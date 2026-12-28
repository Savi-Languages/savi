import posthog from "posthog-js";
import { Capacitor } from "@capacitor/core";
import {
  analyticsEnabled,
  POSTHOG_PRIVACY_CONFIG,
  subscribeToAnalyticsEvents,
} from "@savi/ui";
const enabled = analyticsEnabled(import.meta.env);
if (enabled) {
  posthog.init(import.meta.env.VITE_POSTHOG_KEY, {
    ...POSTHOG_PRIVACY_CONFIG,
    before_send: (event) =>
      POSTHOG_PRIVACY_CONFIG.before_send(
        event,
        import.meta.env.VITE_POSTHOG_KEY,
      ),
    api_host: import.meta.env.VITE_POSTHOG_HOST,
    autocapture: false,
    capture_pageview: false,
    disable_session_recording: true,
    capture_exceptions: false,
  });
  posthog.register({
    app_version: import.meta.env.VITE_APP_VERSION,
    app_platform: Capacitor.getPlatform(),
  });
  subscribeToAnalyticsEvents(({ event, properties }) =>
    posthog.capture(event, properties),
  );
}
/**
 * Same pseudonymous account identity as other hosts; no study content or email.
 */
export function identifyMobileAnalytics(owner: string | null): void {
  if (!enabled) return;
  if (owner) {
    posthog.identify(owner);
    posthog.setInternalOrTestUser();
  } else posthog.reset();
}
