// Written before saviError.ts exists. Every test here is a requirement from
// the founder's brief: errors propagate as objects, the UI can show as much or
// as little as it likes, the full text is always available, and every fault is
// reported — without ever handing the third-party pipe something it must not
// have.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { subscribeToAnalyticsEvents } from "./analytics";
import type { SaviAnalyticsEvent } from "./analytics";
import { FAULT_SUMMARIES, SaviError, fault, toSaviError } from "./saviError";

let seen: SaviAnalyticsEvent[] = [];
let unsubscribe = () => {};

beforeEach(() => {
  seen = [];
  unsubscribe = subscribeToAnalyticsEvents((e) => seen.push(e));
});
afterEach(() => unsubscribe());

describe("fault", () => {
  it(
    "carries the component, the code, " + "a descriptor, and the full detail",
    () => {
      const f = fault({
        component: "chat.planner",
        code: "brief_unparsable",
        detail: "second attempt returned: ```json\n{oh no",
      });
      expect(f).toBeInstanceOf(Error);
      expect(f.component).toBe("chat.planner");
      expect(f.code).toBe("brief_unparsable");
      expect(f.summary).toBe(FAULT_SUMMARIES.brief_unparsable);
      expect(f.detail).toContain("oh no");
    },
  );

  it(
    "derives the descriptor from the code — a caller cannot supply free " +
      "text",
    () => {
      // Structural, not editorial: `summary` is the one field that goes to the
      // analytics pipe besides the code, so it must be impossible to put
      // learner text in it. There is no `summary` parameter at all.
      const f = fault({
        component: "x",
        code: "brief_unparsable",
        detail: "María's passport",
      });
      expect(f.summary).toBe(FAULT_SUMMARIES.brief_unparsable);
      expect(f.summary).not.toContain("María");
    },
  );

  it(
    "falls back to the code itself when " + "the code is not in the dictionary",
    () => {
      const f = fault({ component: "x", code: "something_new" });
      expect(f.summary).toBe("something_new");
    },
  );

  it("reads as one line, component first, for a log or a toast", () => {
    const f = fault({ component: "chat.planner", code: "brief_unparsable" });
    expect(f.message).toBe(
      `chat.planner/brief_unparsable: ${FAULT_SUMMARIES.brief_unparsable}`,
    );
  });
});

describe("reporting", () => {
  it("reports every fault the moment it is made", () => {
    // At CONSTRUCTION rather than where it is displayed: a fault that is
    // swallowed, retried, or lost on a path nobody reviewed is exactly the
    // one worth knowing about, and "remember to report it" is not a mechanism.
    fault({ component: "chat.planner", code: "brief_unparsable" });
    expect(seen).toHaveLength(1);
    expect(seen[0].event).toBe("fault");
    expect(seen[0].properties).toMatchObject({
      component: "chat.planner",
      code: "brief_unparsable",
      summary: FAULT_SUMMARIES.brief_unparsable,
    });
  });

  it("NEVER puts the detail on the wire", () => {
    // Hard constraint #2. A detail carries provider bodies, prompts and the
    // learner's own lines; the pipe gets codes and numbers.
    fault({
      component: "chat.orchestrator",
      code: "ai_chain_failed",
      detail:
        "anthropic: 529 overloaded — prompt was 'Necesito ayuda con mi maleta'",
    });
    const serialized = JSON.stringify(seen[0]);
    expect(serialized).not.toContain("maleta");
    expect(serialized).not.toContain("529 overloaded");
    expect(Object.keys(seen[0].properties ?? {})).not.toContain("detail");
  });

  it("carries numeric and boolean facts, which are safe", () => {
    fault({
      component: "api",
      code: "http_error",
      facts: { status: 502, retried: true },
    });
    expect(seen[0].properties).toMatchObject({ status: 502, retried: true });
  });

  it("reports a fault once, however many times it is handled", () => {
    // Caught, wrapped, rethrown, caught again: one event, or the counts lie.
    const f = fault({ component: "chat.planner", code: "brief_unparsable" });
    toSaviError(f, { component: "chat.scene", code: "scene_unplannable" });
    toSaviError(f, { component: "ui", code: "scene_unplannable" });
    expect(seen).toHaveLength(1);
  });

  it("stays silent for a fault that is part of normal flow", () => {
    fault({ component: "chat.history", code: "not_found", expected: true });
    expect(seen).toHaveLength(0);
  });

  it("never lets a reporting failure become a product failure", () => {
    const stop = subscribeToAnalyticsEvents(() => {
      throw new Error("ad blocker");
    });
    expect(() => fault({ component: "x", code: "y" })).not.toThrow();
    stop();
  });
});

describe("toSaviError", () => {
  it("passes a fault straight through", () => {
    const f = fault({ component: "chat.planner", code: "brief_unparsable" });
    expect(toSaviError(f, { component: "ui", code: "unknown" })).toBe(f);
  });

  it("turns an ApiError into a fault, keeping the status as a fact", () => {
    const api = new ApiError(
      502,
      "server error 502",
      "https://x.test/v2/ai/chat",
      "no model available",
    );
    const f = toSaviError(api, {
      component: "chat.planner",
      code: "scene_unplannable",
    });
    expect(f.component).toBe("chat.planner");
    expect(f.facts?.status).toBe(502);
    // The server's own words are detail — useful, and never transmitted.
    expect(f.detail).toContain("no model available");
  });

  it(
    "lets the SERVER's own component and code win, keeping ours as the " +
      "wrapper",
    () => {
      // "cloud.ai/ai_chain_failed" is what actually broke; "chat.planner/
      // scene_unplannable" is this layer describing it. Both survive, and the
      // UI shows the deeper one.
      const api = new ApiError(
        502,
        "HTTP 502",
        "https://x.test/v2/ai/chat",
        "no model available",
        "cloud.ai",
        "ai_chain_failed",
      );
      const f = toSaviError(api, {
        component: "chat.planner",
        code: "scene_unplannable",
      });
      expect(f.component).toBe("chat.planner");
      expect(f.cause?.component).toBe("cloud.ai");
      expect(f.cause?.code).toBe("ai_chain_failed");
      expect(f.chain().map((x) => x.code)).toEqual([
        "scene_unplannable",
        "ai_chain_failed",
      ]);
    },
  );

  it("keeps the stack of a plain Error in the detail", () => {
    const f = toSaviError(new Error("boom"), { component: "x", code: "y" });
    expect(f.detail).toContain("boom");
  });

  it("survives something that is not an Error at all", () => {
    const f = toSaviError("just a string", { component: "x", code: "y" });
    expect(f.detail).toContain("just a string");
  });
});

describe("the chain", () => {
  it("keeps the cause, so the UI can show where a failure started", () => {
    const low = fault({
      component: "api",
      code: "http_error",
      facts: { status: 502 },
    });
    const high = toSaviError(low, {
      component: "chat.planner",
      code: "scene_unplannable",
    });
    // Wrapping an already-reported fault does not re-report, and does not
    // lose it: the original is still the one that explains the failure.
    expect(high).toBe(low);
  });

  it("wraps a fault under a new component when asked, keeping both", () => {
    const low = fault({
      component: "api",
      code: "http_error",
      facts: { status: 502 },
    });
    const high = fault({
      component: "chat.planner",
      code: "scene_unplannable",
      cause: low,
    });
    expect(high.cause).toBe(low);
    expect(high.chain().map((f) => f.code)).toEqual([
      "scene_unplannable",
      "http_error",
    ]);
  });

  it("renders the whole chain as text, for the copy button", () => {
    const low = fault({
      component: "api",
      code: "http_error",
      facts: { status: 502 },
      detail: "upstream said no",
    });
    const high = fault({
      component: "chat.planner",
      code: "scene_unplannable",
      cause: low,
    });
    const text = high.toText();
    expect(text).toContain("chat.planner/scene_unplannable");
    expect(text).toContain("api/http_error");
    expect(text).toContain("upstream said no");
    expect(text).toContain("status=502");
  });
});

describe("SaviError as a class", () => {
  it("is throwable and catchable like any error", () => {
    expect(() => {
      throw fault({ component: "x", code: "y" });
    }).toThrow(SaviError);
  });
});

// ── House style, enforced rather than reviewed ───────────────────────────────
//
// Both of these were editorial conventions for about a day, and both broke the
// same way: a dictionary swept clean by hand grows a dash back on the next
// entry somebody adds, and a summary written as a fragment reads fine alone
// and wrong the moment `faultHeadline` puts something in front of it.

describe("FAULT_SUMMARIES, as copy", () => {
  it("contains no em dash anywhere", () => {
    // Not a typographic preference: the joiner in faultPresentation.ts is a
    // colon precisely so that a two-layer headline cannot invent one either,
    // and a dash inside a summary would put it back.
    const offenders = Object.entries(FAULT_SUMMARIES).filter(([, s]) =>
      s.includes("—"),
    );
    expect(offenders).toEqual([]);
  });

  it("is written as sentences, capital and all", () => {
    // Several summaries are TWO sentences ("...is out of credit. Top one
    // up..."), and a renderer that uppercases the first character cannot fix
    // the second one. So the dictionary carries the capital and the renderer
    // only adds the final full stop.
    const offenders = Object.entries(FAULT_SUMMARIES).filter(
      ([, s]) => s[0] !== s[0].toUpperCase(),
    );
    expect(offenders).toEqual([]);
  });

  it("leaves the final full stop to the renderer", () => {
    const offenders = Object.entries(FAULT_SUMMARIES).filter(([, s]) =>
      s.endsWith("."),
    );
    expect(offenders).toEqual([]);
  });
});
