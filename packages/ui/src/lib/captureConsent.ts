// Capture consent (SV-37): the user's explicit, recorded agreement that Savi
// may listen to system audio and turn it into learning data.
//
// Savi's central promise is that it hears a lot and keeps almost none of it —
// transcription is on device, raw ambient audio is never stored, and only
// decontextualized word events sync. That promise is only worth anything if the
// user was actually told, once, in plain language. Until 0.47.0 the app went
// straight from the login form into an always-on listener and said nothing.
//
// ## Stored in the roaming settings KV, not localStorage
//
// Consent follows the ACCOUNT, not the device. A record that lived in
// localStorage would re-ask on every new machine, which trains people to click
// through it, and would leave no answer to "did this user ever agree?".
//
// Uses the EXISTING generic settings KV (`PUT /v2/settings/{key}` +
// `GET /v2/settings`) — no new endpoint, no migration.
//
// The key is FLAT, and that is not a style choice. SV-16 stores a setting value
// decomposed into one row per scalar leaf, keyed by the dotted path
// (`audioSync.enabled`), and groups leaves back together by their FIRST dotted
// segment. A dotted top-level key therefore does not survive the round trip:
// writing `privacy.captureConsent` produced leaves under the top key `privacy`
// and read back as `settings.privacy.captureConsent`, so a lookup of
// `settings["privacy.captureConsent"]` found nothing and the disclosure showed
// again on every startup (founder report). Every other setting — `audioSync`,
// `condensedPlayback`, `targetLanguage` — is flat for the same reason.
//
// ## Pending, accepted, needed and retryable error
//
// `unknown` represents a pending request. The settings load is async and
// runs after the first render, so a two-state model shows the consent screen
// for a frame to somebody who accepted months ago on another device. Callers
// must render nothing (or a loading state) while consent is `unknown`.

import { useSyncExternalStore } from "react";
import type { ApiClient } from "./api";

const SETTING_KEY = "captureConsent";

/** Bumped only when the DISCLOSURE materially changes — a new data category, a
 *  new destination for audio. Re-asking for a copy edit would be noise; not
 *  re-asking for a substantive change would make the record a lie. */
export const CONSENT_VERSION = 1;

export interface CaptureConsent {
  acceptedAtMs: number;
  version: number;
}

export type ConsentState =
  | { status: "unknown" }
  | { status: "error" }
  | { status: "accepted"; consent: CaptureConsent }
  | { status: "needed" };

let current: ConsentState = { status: "unknown" };
let generation = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getConsentState(): ConsentState {
  return current;
}

/** Parse a stored row. Anything malformed, or accepted against an older
 *  disclosure, counts as not accepted — the record has to mean what it says. */
function parse(value: unknown): CaptureConsent | null {
  const v = (value ?? {}) as Partial<CaptureConsent>;
  if (typeof v.acceptedAtMs !== "number" || !Number.isFinite(v.acceptedAtMs))
    return null;
  if (v.version !== CONSENT_VERSION) return null;
  return { acceptedAtMs: v.acceptedAtMs, version: v.version };
}

/**
 * Load the consent record from the cloud (call on sign-in).
 *
 * An unreachable cloud leaves a retryable error rather than `needed`: a
 * network blip must not re-ask somebody who already agreed, and it must not
 * silently let capture proceed either.
 */
export async function loadCaptureConsent(
  api: ApiClient,
  options: {
    retry?: boolean;
    settings?: ReturnType<ApiClient["getSettings"]>;
    active?: () => boolean;
  } = {},
): Promise<void> {
  const request = ++generation;
  const active = () => request === generation && (options.active?.() ?? true);
  // Keep playback mounted during a same-account token refresh. A valid
  // response without current consent must still return to the disclosure.
  const settled = current.status === "accepted" || current.status === "needed";
  if (!options.retry) {
    current = { status: "unknown" };
    emit();
  }
  try {
    const res = await (options.settings ?? api.getSettings("captureConsent"));
    if (!active()) return;
    const consent = parse(res.settings[SETTING_KEY]?.value);
    current = consent ? { status: "accepted", consent } : { status: "needed" };
  } catch {
    if (!active() || (options.retry && settled)) return;
    current = { status: "error" };
  }
  emit();
}

/**
 * Record acceptance. Resolves once the cloud has it.
 *
 * Deliberately NOT optimistic, unlike the other roaming settings: this is the
 * record that the user was asked and agreed. Flipping the UI first and letting
 * the write fail silently would drop somebody straight into a listening app
 * with nothing on file — the exact situation the screen exists to prevent. A
 * failed write throws so the screen can say so and keep blocking.
 */
export async function acceptCaptureConsent(api: ApiClient): Promise<void> {
  const request = ++generation;
  const consent: CaptureConsent = {
    acceptedAtMs: Date.now(),
    version: CONSENT_VERSION,
  };
  await api.putSetting(SETTING_KEY, consent, consent.acceptedAtMs);
  if (request !== generation)
    throw new Error("Account changed. Please try again.");
  current = { status: "accepted", consent };
  emit();
}

/** Reset to `unknown` — used on sign-out so the next account starts clean
 *  rather than inheriting the previous user's answer. */
export function resetCaptureConsent(): void {
  generation++;
  current = { status: "unknown" };
  emit();
}

export function useConsentState(): ConsentState {
  return useSyncExternalStore(subscribe, getConsentState, getConsentState);
}
