// Scene-practice consent (SV-10): the user's recorded agreement that scene
// transcripts may be stored in the cloud and that voice input is transcribed
// off-device.
//
// A near-clone of `captureConsent.ts`, and deliberately a SEPARATE record
// rather than a bump of that one. They cover different promises: capture
// consent is about audio Savi overhears and never uploads, while this is about
// text and speech the user deliberately produces and which does leave the
// device. Folding them together would make one screen answer for both, and
// re-ask everybody about ambient capture the day scenes shipped.
//
// The key is FLAT for the reason captureConsent documents at length: SV-16
// stores a setting decomposed into one row per scalar leaf keyed by dotted
// path, and groups them by the FIRST segment — so a dotted top-level key does
// not survive the round trip, and the disclosure would reappear on every
// startup.
//
// Three states, not two: the settings load is async and runs after first
// render, so a two-state model flashes the disclosure at somebody who accepted
// months ago on another device.

import { useSyncExternalStore } from "react";
import type { ApiClient } from "../api";

const SETTING_KEY = "chatConsent";

/** Bumped only when the DISCLOSURE materially changes — a new data category,
 *  a new destination. Re-asking for a copy edit is noise; not re-asking for a
 *  substantive change makes the record a lie. */
export const CHAT_CONSENT_VERSION = 2;

export interface ChatConsent {
  acceptedAtMs: number;
  version: number;
}

export type ChatConsentState =
  | { status: "unknown" }
  | { status: "accepted"; consent: ChatConsent }
  | { status: "needed" };

let current: ChatConsentState = { status: "unknown" };
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getChatConsentState(): ChatConsentState {
  return current;
}

export function parseChatConsent(value: unknown): ChatConsent | null {
  const v = (value ?? {}) as Partial<ChatConsent>;
  if (typeof v.acceptedAtMs !== "number" || !Number.isFinite(v.acceptedAtMs))
    return null;
  if (v.version !== CHAT_CONSENT_VERSION) return null;
  return { acceptedAtMs: v.acceptedAtMs, version: v.version };
}

/** Load the record. An unreachable cloud leaves the state `unknown` rather
 *  than `needed`: a network blip must not re-ask somebody who already agreed,
 *  and must not let a scene start unasked either. The caller waits. */
export async function loadChatConsent(api: ApiClient): Promise<void> {
  try {
    const res = await api.getSettings();
    const consent = parseChatConsent(res.settings[SETTING_KEY]?.value);
    current = consent ? { status: "accepted", consent } : { status: "needed" };
  } catch {
    current = { status: "unknown" };
  } finally {
    emit();
  }
}

/** Record acceptance. Deliberately NOT optimistic: this is the record that the
 *  user was asked and agreed, and flipping the UI first would start a scene —
 *  uploading a transcript — with nothing on file. A failed write throws so the
 *  screen can say so and keep blocking. */
export async function acceptChatConsent(api: ApiClient): Promise<void> {
  const consent: ChatConsent = {
    acceptedAtMs: Date.now(),
    version: CHAT_CONSENT_VERSION,
  };
  await api.putSetting(SETTING_KEY, consent, consent.acceptedAtMs);
  current = { status: "accepted", consent };
  emit();
}

/** Reset on sign-out, so the next account starts clean rather than inheriting
 *  the previous user's answer. */
export function resetChatConsent(): void {
  current = { status: "unknown" };
  emit();
}

export function useChatConsent(): ChatConsentState {
  return useSyncExternalStore(
    subscribe,
    getChatConsentState,
    getChatConsentState,
  );
}
