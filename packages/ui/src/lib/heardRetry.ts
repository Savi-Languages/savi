/** Must match the receipt backend's admission window. Never re-key an expired
 * event or move its timestamp forward: that would turn a retry into a listen.
 */
export const HEARD_RETRY_AGE_MS = 30 * 86_400_000;
export const heardRetryExpired = (
  occurredAtMs: number | undefined,
  now = Date.now(),
) =>
  typeof occurredAtMs === "number" &&
  Number.isFinite(occurredAtMs) &&
  occurredAtMs < now - HEARD_RETRY_AGE_MS;
