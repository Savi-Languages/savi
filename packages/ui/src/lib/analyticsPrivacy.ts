// What PostHog may see of the page itself (hard constraint #2).
//
// `trackAnalyticsEvent` only ever carries codes and numbers, but posthog-js
// adds properties of its own to EVERY event — `$current_url`, `$pathname`,
// `$referrer`, the `$initial_*` person properties. Since every screen has a
// URL (0.76.4) those carry per-user show/episode tokens (opaque, but stable
// ids — and a URL from an older build may still hold titles). Its defaults also
// autocapture a clicked element's TEXT (an episode row, a show name) and can
// record sessions.
//
// Both hosts spread `POSTHOG_PRIVACY_CONFIG` into `posthog.init`, so the rule
// lives — and is tested — once. Vendor-free on purpose: `packages/ui` must not
// import posthog-js; the config is plain data plus a plain function.

import { redactRoutePath } from "./navigation";

/** Rewrite a URL (or bare path) to its route template, dropping the query and
 *  fragment. A same-app URL keeps its origin, so dashboards still group by
 *  host; anything unparseable becomes `/:other`. */
export function redactUrl(value: string): string {
  // posthog-js sentinels (`$direct` referrer) are not URLs; keep them.
  if (value.startsWith("$")) return value;
  if (value.startsWith("/")) return redactRoutePath(value.split(/[?#]/)[0]);
  try {
    const url = new URL(value);
    // `origin` is the string "null" for non-special schemes — the desktop
    // webview's tauri://localhost — so spell scheme + host out instead.
    const base =
      url.origin !== "null" ? url.origin : `${url.protocol}//${url.host}`;
    return base + redactRoutePath(url.pathname);
  } catch {
    return "/:other";
  }
}

/** Link targets autocapture records for a clicked element — `attr__href`
 *  and `href` — e.g. a TMDB link naming the exact episode watched.
 *  `mask_all_element_attributes` does not cover them. */
const HREF_ATTR = /(?:attr__)?href="/;
/** Exact only when the chain holds no backslash: then every `"` is a real
 *  delimiter, because the SDK escapes a quote inside a value as `\"`. */
const HREF_IN_CHAIN = /(?:attr__)?href="[^"]*"/g;

/** Strip link targets from `$elements_chain`. The SDK escapes `"` inside a
 *  value but not the backslash itself, so once a backslash is present a
 *  backslash-quote is either an escaped quote or a trailing backslash plus
 *  the closing quote — undecidable, and every parse that guesses can leave
 *  link text behind. A chain with a link AND a backslash is dropped whole:
 *  losing one click's element path costs analytics nothing that matters. */
function stripHrefs(chain: string): string {
  if (!HREF_ATTR.test(chain)) return chain;
  if (chain.includes("\\")) return "";
  return chain.replace(HREF_IN_CHAIN, "");
}

const privateKeys = new Set([
  "text",
  "detail",
  "transcript",
  "transcripttext",
  "episodetitle",
  "episodeid",
  "libraryid",
  "lemma",
  "path",
  "filepath",
  "audiobytes",
  "rawaudio",
  "token",
  "accesstoken",
  "refreshtoken",
]);

function isPrivate(key: string) {
  return privateKeys.has(key.replace(/[^a-z]/gi, "").toLowerCase());
}

/** Is this property one that holds a URL or path? Matches posthog-js's own
 *  names (`$current_url`, `$pathname`, `$referrer`, `$initial_current_url`,
 *  `$initial_pathname`, `$initial_referrer`, `$prev_pageview_pathname`, …). */
function isUrlProperty(key: string): boolean {
  return /url|pathname|referrer/i.test(key) && !/referring_domain/i.test(key);
}

/**
 * Error text, made safe to send. `ApiError` messages embed the request path —
 * `HTTP 404 from host/v2/episodes/<episode id>/takes — <server detail>` — and
 * an episode id carries the show and episode titles. A path can hold spaces
 * and anything else, so there is no reliable end to cut at: everything from
 * `/v2/` on is replaced (the status and host before it stay, which is what a
 * crash report needs). Full URLs elsewhere in the text keep only their origin
 * and route template, and the rest of the message after one is dropped.
 */
export function scrubErrorText(text: string): string {
  const api = text.indexOf("/v2/");
  if (api !== -1) return `${text.slice(0, api)}/v2/:path`;
  const url = /\b[a-z][a-z0-9+.-]*:\/\/\S+/i.exec(text);
  if (url) return `${text.slice(0, url.index)}${redactUrl(url[0])}`;
  return text;
}

/** Properties that would otherwise carry page text. */
const TEXT_PROPERTIES = new Set([
  "title",
  "$title",
  "$el_text",
  "$exception_steps",
]);

/**
 * A copy of `props` with every URL/path value redacted and page text dropped.
 */
export function redactProperties(
  props: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!props) return props;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (TEXT_PROPERTIES.has(key) || isPrivate(key)) continue;
    if (key === "$exception_list" && Array.isArray(value)) {
      // `$exception` events: each entry's `value` is the error message.
      out[key] = value.map((ex) =>
        ex &&
        typeof ex === "object" &&
        typeof (ex as { value?: unknown }).value === "string"
          ? {
              ...(ex as object),
              value: scrubErrorText((ex as { value: string }).value),
            }
          : ex,
      );
    } else if (key === "$exception_message" && typeof value === "string")
      out[key] = scrubErrorText(value);
    else if (key === "$elements_chain" && typeof value === "string")
      out[key] = stripHrefs(value);
    else if (key === "$elements" && Array.isArray(value)) {
      out[key] = value.map((el) => {
        if (!el || typeof el !== "object") return el;
        const {
          href: _href,
          attr__href: _attrHref,
          ...rest
        } = el as Record<string, unknown>;
        return rest;
      });
    } else if (typeof value === "string" && isUrlProperty(key))
      out[key] = redactUrl(value);
    else if (
      (key === "$set" || key === "$set_once" || key === "facts") &&
      value &&
      typeof value === "object"
    ) {
      out[key] = redactProperties(value as Record<string, unknown>);
    } else out[key] = value;
  }
  return out;
}

/** The slice of a posthog-js `CaptureResult` this touches. */
export interface CapturedEvent {
  event?: string;
  properties?: Record<string, unknown>;
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
}

/** posthog-js `before_send`: runs on every event, autocaptured ones included,
 *  right before it leaves the device. */
export function redactCapturedEvent<T extends CapturedEvent | null>(
  event: T,
  projectKey?: string,
): T {
  if (!event) return event;
  const properties = redactProperties(event.properties);
  // The SDK rejects events without its public project identifier.
  // Never accept an arbitrary token from event or person properties.
  if (properties && projectKey && event.properties?.token === projectKey)
    properties.token = projectKey;
  return {
    ...event,
    properties,
    ...(event.$set ? { $set: redactProperties(event.$set) } : {}),
    ...(event.$set_once
      ? { $set_once: redactProperties(event.$set_once) }
      : {}),
  };
}

/** Spread into `posthog.init(key, { ...POSTHOG_PRIVACY_CONFIG, … })`. */
export const POSTHOG_PRIVACY_CONFIG = {
  before_send: redactCapturedEvent,
  // Autocapture stays (clicks are useful as counts), but never with the
  // element's text or attribute values — those are titles and ids here.
  mask_all_text: true,
  mask_all_element_attributes: true,
  // Session replay is OFF in code, not just in the project settings: its
  // page-meta `href`s and recorded network URLs carry route paths that
  // `before_send` never sees. Turning it on needs a decision about that,
  // not a dashboard toggle. Masking stays as a second line if it ever is.
  disable_session_recording: true,
  // Everything below sends data that `before_send` never sees, and each can be
  // switched on from the PostHog project — so each is pinned off HERE:
  // - /flags carries the raw `$initial_current_url` (query + fragment and
  //   all) on identify and every 5 minutes; no feature flags are used.
  advanced_disable_flags: true,
  // - heatmaps key their data by the full href; web vitals nest $current_url.
  capture_heatmaps: false,
  capture_performance: false,
  // - console capture ships console TEXT, and our console lines name episodes.
  //   `captureConsoleLogs: false` is NOT a pin on its own: in posthog-js
  //   1.409.5 that option can only turn capture ON, and `false` defers to the
  //   project's remote setting. Console capture stays off because
  //   `advanced_disable_flags` (above) also stops remote config from loading.
  //   Keep both; the test pins the pair.
  enable_recording_console_log: false,
  logs: { captureConsoleLogs: false },
  session_recording: {
    maskAllInputs: true,
    maskTextSelector: "*",
  },
} as const;
