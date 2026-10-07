// One error shape for the whole repo.
//
// Before this, a failure three layers down arrived at the UI as a sentence —
// or as nothing at all. `planScene` returned `SceneState | null`, so "every AI
// provider refused", "the brief would not parse twice", "no provider is
// configured" and "you are signed out" all reached the learner as the same
// "Couldn't build a scene just now — try again." The information was not
// hidden; it was destroyed, one layer below the message.
//
// So a failure is an OBJECT, and it carries four things:
//
//   component  where it happened      "chat.planner"
//   code       what happened          "ai_chain_failed"
//   summary    what that code means   "every AI provider refused or failed"
//   detail     everything else        provider bodies, HTTP text, stacks
//
// The UI decides how much of that to show; `detail` is always available behind
// a disclosure, and `toText()` is what the copy button hands over.
//
// ## Two rules that are structural rather than editorial
//
// **`summary` is derived from `code`, never passed in.** It is the only
// human-readable field that reaches the analytics pipe, so there is simply no
// parameter through which learner text could get into it.
//
// **`detail` never leaves the device.** Hard constraint #2: product analytics
// gets codes and numbers only. A detail holds provider error bodies, prompt
// fragments and the learner's own sentences, so it is for the screen and the
// clipboard and nothing else. `facts` is typed to numbers and booleans for the
// same reason — identity belongs in `component` and `code`.
//
// ## Reporting happens at construction
//
// Not where the error is displayed. A fault that is swallowed, retried, or
// lost down a path nobody reviewed is precisely the one worth knowing about,
// and "remember to report it" is not a mechanism. Make one, it is reported —
// once, however many times it is then caught and re-thrown.

import { trackAnalyticsEvent } from "./analytics";

/** Facts safe to transmit: no strings, so no learner text can ride along.
 *  Anything that identifies a thing belongs in `component` or `code`. */
export type FaultFacts = Record<string, number | boolean>;

export interface FaultInit {
  /** Where it happened, coarse to fine: `chat.planner`, `api`, `cloud.ai`. */
  component: string;
  /** What happened — stable, snake_case, and listed in `FAULT_SUMMARIES`. */
  code: string;
  /** Everything a human needs and a third party must not have. Local only. */
  detail?: string;
  /** Numbers and flags worth counting across users. */
  facts?: FaultFacts;
  /** The fault underneath this one. */
  cause?: SaviError;
  /** Part of normal flow — do not report it. Rare, and always argued for at
   *  the call site. */
  expected?: boolean;
}

/**
 * What every `code` means, in one fixed line.
 *
 * This is the dictionary the UI shows and the only prose that reaches the
 * analytics pipe. Adding a code without adding a line here is allowed — the
 * code itself is then shown — but the entry is what makes an error page
 * readable by someone who has never seen the code before.
 */
export const FAULT_SUMMARIES: Record<string, string> = {
  // ── Transport ────────────────────────────────────────────────────────
  http_error: "the server returned an error",
  unreachable: "could not reach the server",
  unauthorized: "not signed in, or the session expired",
  not_found: "that resource does not exist",
  too_large: "the request was larger than the server accepts",
  // ── AI ───────────────────────────────────────────────────────────────
  ai_chain_failed: "every AI provider refused or failed",
  ai_not_configured: "this deployment has no AI provider configured",
  ai_reply_unusable: "the model's reply could not be used",
  ai_model_unavailable: "every provider rejected the model it was asked for",
  stt_not_configured: "this deployment has no speech-to-text provider configured",
  store_not_configured: "this deployment has no scene storage configured",
  // Codes the cloud derives from a status when a handler names none.
  bad_request: "the server rejected the request",
  forbidden: "not allowed",
  rate_limited: "too many requests — wait a moment",
  not_configured: "that feature is not configured on this deployment",
  upstream_failed: "something the server depends on failed",
  unavailable: "the server is temporarily unavailable",
  internal: "the server hit an unexpected error",
  request_failed: "the request failed",
  // ── Scene practice ───────────────────────────────────────────────────
  scene_unplannable: "the scene could not be planned",
  brief_unparsable: "the planner's reply was not a usable scene",
  turn_failed: "the turn could not be played",
  scene_unsaved: "the scene could not be saved",
  scene_unreadable: "the saved scene could not be reopened",
  gloss_failed: "word lookup is unavailable, so word tracking may be wrong",
  stt_failed: "that recording could not be transcribed",
  mic_too_short: "didn't catch that — hold the button down while you speak",
  mic_unavailable: "speaking isn't available here — type your turn instead",
  mic_failed: "the microphone could not be used",
  // ── Views ────────────────────────────────────────────────────────────
  // Most of a view's failures are one of these two. A view with a failure
  // worth distinguishing should add its own code rather than reuse them.
  load_failed: "that could not be loaded",
  words_unloadable: "your words could not be loaded",
  coverage_unloadable: "coverage could not be loaded",
  engagement_unloadable: "your learning time could not be loaded",
  episodes_unloadable: "those episodes could not be loaded",
  watchlist_unloadable: "your watchlist could not be loaded",
  synthesis_unloadable: "that synthesis could not be loaded",
  playback_failed: "playback failed",
  audio_unloadable: "that audio could not be loaded",
  consent_unsaved: "your choice could not be recorded",
  save_failed: "that change could not be saved",
  action_failed: "that did not work",
  delete_failed: "that could not be deleted",
  quota_exhausted: "every stored key is out of quota — try again after midnight UTC",
  opensubs_key_missing: "add an OpenSubtitles API key in Settings to prepare target words",
  // ── Everything else ──────────────────────────────────────────────────
  settings_unsaved: "the setting could not be saved",
  unknown: "something went wrong",
};

export function summaryFor(code: string): string {
  return FAULT_SUMMARIES[code] ?? code;
}

export class SaviError extends Error {
  readonly component: string;
  readonly code: string;
  /** Fixed, from `FAULT_SUMMARIES`. Never supplied by a caller. */
  readonly summary: string;
  readonly detail?: string;
  readonly facts?: FaultFacts;
  readonly cause?: SaviError;

  constructor(init: FaultInit) {
    const summary = summaryFor(init.code);
    super(`${init.component}/${init.code}: ${summary}`);
    this.name = "SaviError";
    this.component = init.component;
    this.code = init.code;
    this.summary = summary;
    this.detail = init.detail;
    this.facts = init.facts;
    this.cause = init.cause;
    if (!init.expected) this.report();
  }

  /** Codes and numbers only — see the module comment. */
  private report(): void {
    trackAnalyticsEvent({
      event: "fault",
      properties: {
        component: this.component,
        code: this.code,
        summary: this.summary,
        ...(this.facts ?? {}),
      },
    });
  }

  /** This fault and everything under it, outermost first. */
  chain(): SaviError[] {
    const out: SaviError[] = [];
    for (let f: SaviError | undefined = this; f; f = f.cause) out.push(f);
    return out;
  }

  /** The whole chain as text — what the copy button hands over, and what a
   *  bug report should contain. Local only: it includes every `detail`. */
  toText(): string {
    return this.chain()
      .map((f, i) => {
        const head = `${i === 0 ? "" : "caused by "}${f.component}/${f.code}: ${f.summary}`;
        const facts = f.facts
          ? Object.entries(f.facts)
              .map(([k, v]) => `${k}=${v}`)
              .join("  ")
          : "";
        return [head, facts, f.detail].filter((s) => s && s.trim() !== "").join("\n  ");
      })
      .join("\n");
  }
}

/** Make a fault. Reports it, once. */
export function fault(init: FaultInit): SaviError {
  return new SaviError(init);
}

/**
 * Normalise anything thrown into a fault.
 *
 * The shape every `catch` block in the repo uses. An existing fault passes
 * straight through — it has already been reported, and re-reporting it at each
 * layer that handles it would make the counts lie. Anything else becomes a
 * fault under the caller's `component`/`code`, with the original preserved in
 * `detail` so nothing is lost on the way up.
 */
export function toSaviError(
  e: unknown,
  as: Omit<FaultInit, "detail" | "cause"> & { detail?: string },
): SaviError {
  if (e instanceof SaviError) return e;

  // `ApiError` is the one other error class in the repo with structure worth
  // keeping. Imported lazily-by-duck-type rather than by reference: `api.ts`
  // imports nothing from here, and a cycle would be worse than this check.
  const api = e as {
    status?: number;
    url?: string;
    detail?: string;
    message?: string;
    component?: string;
    code?: string;
  };
  const isApi = e instanceof Error && e.name === "ApiError" && typeof api.status === "number";

  const detail = [
    as.detail,
    isApi ? api.detail : undefined,
    e instanceof Error ? (e.stack ?? e.message) : String(e),
  ]
    .filter((s): s is string => !!s && s.trim() !== "")
    .join("\n");

  // The SERVER's component and code win over the caller's guess when it sent
  // them: "cloud.ai/ai_chain_failed" is the truth, and "chat.planner/
  // scene_unplannable" is this layer's description of it. The caller's pair
  // becomes the wrapper, so both survive in the chain.
  const fromServer =
    isApi && api.component && api.code
      ? new SaviError({
          component: api.component,
          code: api.code,
          detail,
          facts: typeof api.status === "number" ? { status: api.status } : undefined,
        })
      : undefined;

  return new SaviError({
    ...as,
    detail: fromServer ? undefined : detail,
    cause: fromServer,
    facts: {
      ...(as.facts ?? {}),
      ...(isApi && typeof api.status === "number" ? { status: api.status } : {}),
    },
  });
}
