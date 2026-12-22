// A host-agnostic seam for product analytics.
//
// `packages/ui` is a pure library and must not know that PostHog exists — each
// host binds the vendor itself (apps/*/src/posthog.ts) and subscribes here.
// That keeps the views free of a vendor SDK, keeps the SDK out of any build
// that does not want one, and means swapping vendors touches two files.
//
// ## What may be sent
//
// Codes and numbers. Never transcript text, episode titles, lemmas, or
// anything else describing WHAT the learner is studying — that is
// sensitivity-tiered (hard constraint #2), and this pipe leaves the device for
// a third party. `properties` is typed to primitives to make the boundary
// visible, but the real rule is editorial: if a value came from a subtitle, a
// filename, or the user's library, it does not belong in an event.

export interface SaviAnalyticsEvent {
  event: string;
  properties?: Record<string, string | number | boolean>;
}

const listeners = new Set<(event: SaviAnalyticsEvent) => void>();

export function trackAnalyticsEvent(event: SaviAnalyticsEvent): void {
  for (const listener of listeners) {
    // Isolated, because these are called from inside real work — a rating
    // being submitted, a clip falling back to speech. A vendor SDK that throws
    // (blocked request, ad blocker, bad key) would otherwise abort the loop
    // AND propagate into the view that emitted the event, so a reporting
    // failure would become a product failure. Reporting is never worth that.
    try {
      listener(event);
    } catch (e) {
      console.warn("savi: analytics listener threw", e);
    }
  }
}

export function subscribeToAnalyticsEvents(
  listener: (event: SaviAnalyticsEvent) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The subset of `import.meta.env` this decision needs. Passed in rather than
 *  read directly, so the rule is testable and the library depends on no one
 *  host's env typing. */
export interface AnalyticsEnv {
  PROD?: boolean;
  VITE_POSTHOG_KEY?: string;
  VITE_POSTHOG_HOST?: string;
  VITE_POSTHOG_ENABLE_IN_DEV?: string;
}

/**
 * Should this build send analytics at all?
 *
 * Development is silent by default. A dev run is someone poking at half-built
 * things — its events land in the same funnels as real ones, and a single
 * debugging session can generate hundreds. `pnpm dev:local:* --db` sets
 * `VITE_POSTHOG_ENABLE_IN_DEV=1`, because that is the run touching the REAL
 * database, so its sessions are real study rather than scratch data.
 *
 * `dev:remote:*` deliberately does NOT: it talks to the deployed cloud, so its
 * events are indistinguishable from genuine production usage — the very data
 * they would corrupt.
 *
 * Missing credentials are a NO-OP, never an error: a contributor without keys
 * must still be able to run the app. (The setup wizard's version threw in dev,
 * which would have made keys mandatory to develop at all.)
 */
export function analyticsEnabled(env: AnalyticsEnv): boolean {
  if (!env.VITE_POSTHOG_KEY?.trim() ||
      !env.VITE_POSTHOG_HOST?.trim()) return false;
  return Boolean(env.PROD) || env.VITE_POSTHOG_ENABLE_IN_DEV === "1";
}
