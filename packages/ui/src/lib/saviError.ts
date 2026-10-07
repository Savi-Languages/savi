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
 * ## Codes are repo-wide vocabulary, not a feature's property
 *
 * This list is deliberately NOT grouped by feature. `gloss_failed` is not
 * scene practice's code — glossing happens wherever a learner taps a word,
 * and a code that looked like it belonged to one screen would be re-invented
 * under a second name on the next. The grouping below is by the KIND of thing
 * that went wrong, which is the only thing a reader of a code needs.
 *
 * ## Two layers, and only one of them is informative
 *
 * An **activity** code names what the learner was doing. On its own it says
 * nothing they could not already see — `gloss_failed` tells someone staring
 * at a missing gloss box that the gloss box is missing. It exists so the
 * headline can name the activity before the reason: *"Word lookup failed —
 * every stored AI key is out of credit."*
 *
 * A **cause** code names why, at the most specific level anything in the
 * stack actually knows. That is the level worth reading, so it is the one
 * `faultHeadline` ends on and `faultTag` quotes. The levels in between — the
 * HTTP status, the provider's own body — are not thrown away: the status
 * rides in `facts`, the body in `detail`, and both are in `toText()`.
 *
 * So a gloss call that fails because the account is out of credit is
 * `chat.gloss/gloss_failed` wrapping `cloud.ai/ai_credit_exhausted`, with
 * `status=502` and the provider's own sentence in the detail — never a bare
 * `http_error`, and never a bare `gloss_failed`.
 *
 * **Write a cause summary as the thing to DO about it** where there is one.
 * "every stored AI key is out of credit" beats "the provider returned 402".
 */
export const FAULT_SUMMARIES: Record<string, string> = {
  // ══ ACTIVITY ══ what the learner was doing. Never the whole story; these
  // are the wrapper a cause hangs under. See the note above.
  load_failed: "that could not be loaded",
  save_failed: "that change could not be saved",
  delete_failed: "that could not be deleted",
  action_failed: "that did not work",
  gloss_failed: "word lookup failed",
  correction_failed: "that could not be checked",
  playback_failed: "playback failed",
  scene_unplannable: "the scene could not be planned",
  turn_failed: "the turn could not be played",
  scene_unsaved: "the scene could not be saved",
  scene_unreadable: "the saved scene could not be reopened",
  words_unloadable: "your words could not be loaded",
  coverage_unloadable: "coverage could not be loaded",
  engagement_unloadable: "your learning time could not be loaded",
  episodes_unloadable: "those episodes could not be loaded",
  watchlist_unloadable: "your watchlist could not be loaded",
  synthesis_unloadable: "that synthesis could not be loaded",
  audio_unloadable: "that audio could not be loaded",
  consent_unsaved: "your choice could not be recorded",
  settings_unsaved: "the setting could not be saved",

  // ══ CAUSE: the account ══ someone has to change something they own.
  ai_credit_exhausted:
    "every stored AI key is out of credit — top one up, or add another provider's key in Settings",
  ai_key_rejected: "the stored AI key was rejected — replace it in Settings",
  opensubs_key_missing: "add an OpenSubtitles API key in Settings to prepare target words",
  quota_exhausted: "every stored key is out of quota — try again after midnight UTC",
  unauthorized: "not signed in, or the session expired",
  forbidden: "not allowed",

  // ══ CAUSE: configuration ══ the deployment, not the learner.
  ai_not_configured: "this deployment has no AI provider configured",
  ai_model_unavailable:
    "every provider rejected the model it was asked for — the fix is a model id, not a retry",
  stt_not_configured: "this deployment has no speech-to-text provider configured",
  store_not_configured: "this deployment has no scene storage configured",
  not_configured: "that feature is not configured on this deployment",

  // ══ CAUSE: the far end, right now ══ wait, or try again.
  ai_rate_limited: "the AI provider is rate-limiting this key — wait a moment",
  ai_provider_down: "the AI provider is down or overloaded",
  rate_limited: "too many requests — wait a moment",
  unavailable: "the server is temporarily unavailable",
  unreachable: "could not reach the server",
  upstream_failed: "something the server depends on failed",

  // ══ CAUSE: what was sent ══ the request itself was wrong.
  ai_context_too_long: "the conversation is longer than the model accepts",
  too_large: "that was larger than the server accepts",
  bad_request: "the server rejected the request",
  not_found: "that resource does not exist",

  // ══ CAUSE: the reply ══ it arrived and was unusable.
  brief_unparsable: "the planner's reply was not a usable scene",
  ai_reply_unusable: "the model's reply could not be used",
  stt_failed: "that recording could not be transcribed",

  // ══ CAUSE: the microphone ══
  mic_too_short: "didn't catch that — hold the button down while you speak",
  mic_unavailable: "speaking isn't available here — type your turn instead",
  mic_failed: "the microphone could not be used",

  // ══ CAUSE: last resorts ══ reached only when nothing more specific was
  // known. A code landing here often means a layer below swallowed a reason.
  ai_chain_failed: "every AI provider failed, for different reasons",
  http_error: "the server returned an error",
  internal: "the server hit an unexpected error",
  store_failed: "the local database could not be read or written",
  request_failed: "the request failed",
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
