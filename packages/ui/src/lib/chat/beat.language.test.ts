import {
  orchestratorOk,
  input,
  scene,
  persona,
  settings,
} from "./beat.testFixtures";
import { describe, expect, it } from "vitest";
import { resolveTurn } from "./beat";
import type { ScenePorts } from "./beat";
import { FakeGloss, FakeLlm } from "./testing/fakeLlm";
import type { SceneState } from "./types";
import { ApiError } from "../api";

describe("difficulty steering", () => {
  /**
   * Ports whose gloss knows NOTHING, so every content word reads as unknown.
   */
  function hardPorts(llm: FakeLlm): ScenePorts {
    let n = 0;
    return {
      llm,
      gloss: new FakeGloss({}, {}, 0.8) as unknown as ScenePorts["gloss"],
      now: () => 1000,
      id: () => `line-${++n}`,
    };
  }

  it(
    "asks for a simpler line when one " + "lands over the learner's head",
    async () => {
      const hard = JSON.stringify({
        say: "Deberá abonar el excedente de equipaje.",
        do: "",
      });
      const easy = JSON.stringify({ say: "Cuesta más.", do: "" });
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", hard, easy);

      const st = scene([persona("agent", "L")]);
      const r = await resolveTurn({
        state: st,
        act: { mode: "speech", text: "Hola" },
        settings,
        // The simpler line is two content words — below MIN_WORDS_TO_JUDGE, so
        // it is not judged at all and is kept.
        ports: hardPorts(llm),
      });
      expect(llm.labels()).toContain("character:agent:simplify");
      expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe(
        "Cuesta más.",
      );
    },
  );

  it("keeps the original when the 'simpler' line is no easier", async () => {
    // A wasted round trip is not a reason to discard a line that at least
    // said what the character meant.
    const hard = JSON.stringify({
      say: "Deberá abonar el excedente de equipaje.",
      do: "",
    });
    const alsoHard = JSON.stringify({
      say: "Tendrá que abonar el excedente igualmente.",
      do: "",
    });
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", hard, alsoHard);
    const r = await resolveTurn({
      state: scene([persona("agent", "L")]),
      act: { mode: "speech", text: "Hola" },
      settings,
      ports: hardPorts(llm),
    });
    expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe(
      "Deberá abonar el excedente de equipaje.",
    );
  });

  it(
    "returns the gloss for every line, " + "so nothing downstream asks twice",
    async () => {
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", JSON.stringify({ say: "Su pasaporte.", do: "" }));
      const r = await resolveTurn(
        input(llm, scene([persona("agent", "L")]), "Quiero facturar"),
      );
      const agentLine = r.beats.find((b) => b.speaker === "agent")!;
      expect(r.glossed[agentLine.id].map((w) => w.word)).toEqual([
        "Su",
        "pasaporte",
      ]);
      // The learner's own speech is glossed too — that is what turns "they
      // typed something" into "they produced `facturar`".
      expect(r.glossed[r.beats[0].id].map((w) => w.word)).toEqual([
        "Quiero",
        "facturar",
      ]);
    },
  );

  it(
    "does not gloss a non-verbal action " + "as target-language production",
    async () => {
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({ narration: "", speakers: [], goal: "open" }),
        )
        .on("character", JSON.stringify({ say: "Sí.", do: "" }));
      const r = await resolveTurn(
        input(
          llm,
          scene([persona("agent", "L")]),
          "hand over the passport",
          "action",
        ),
      );
      expect(r.glossed[r.beats[0].id]).toEqual([]);
    },
  );

  it(
    "survives a gloss outage — a scene " + "must not stop for a missing label",
    async () => {
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", JSON.stringify({ say: "Sí.", do: "" }));
      let n = 0;
      const r = await resolveTurn({
        state: scene([persona("agent", "L")]),
        act: { mode: "speech", text: "Hola" },
        settings,
        ports: {
          llm,
          gloss: { line: () => Promise.reject(new Error("502")) },
          now: () => 0,
          id: () => `l-${++n}`,
        },
      });
      expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe("Sí.");
    },
  );
});

describe("the words a character is nudged toward", () => {
  const wordy = (
    turn: number,
    lexicon: string[],
    surfaced: Record<string, "npc" | "player"> = {},
  ) => {
    const st = scene([persona("agent", "Lucía")]);
    return { ...st, turn, coverage: { lexicon, surfaced } };
  };

  it("keeps nudging after the planned beats have run out", async () => {
    // The scene outlives its plan on any real run — the planner writes a
    // handful of beats and a five-minute scene plays many more. Reading
    // `beats[turn].pull` directly, a character was handed nothing at all from
    // that point on, which is most of a scene, and the count sat at 0/6.
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "Claro.", gesture: "" }));
    await resolveTurn(input(llm, wordy(9, ["maleta", "factura"]), "Hola"));
    const prompt = llm.promptsFor("character:agent").join();
    expect(prompt).toContain("maleta");
    expect(prompt).toContain("factura");
  });

  it("stops nudging toward a word that has already surfaced", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "Claro.", gesture: "" }));
    await resolveTurn(
      input(llm, wordy(0, ["maleta", "factura"], { maleta: "npc" }), "Hola"),
    );
    const prompt = llm.promptsFor("character:agent").join();
    expect(prompt).toContain("factura");
    expect(prompt.split("<vocabulary>")[1] ?? "").not.toContain("maleta");
  });
});

describe("the focus word through a turn", () => {
  it(
    "reaches the character the orchestrator picked it for, and the " +
      "diagnostic",
    async () => {
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({
            narration: "",
            speakers: ["a"],
            focus: { a: "maleta" },
            goal: "open",
          }),
        )
        .on("character", JSON.stringify({ say: "¿Y su maleta?", gesture: "" }));
      const st = scene([persona("a", "A"), persona("b", "B")]);
      const r = await resolveTurn(input(llm, st, "hola"));
      expect(llm.promptsFor("character:a").join()).toMatch(
        /The one this moment calls for: maleta/,
      );
      expect(r.diagnostics.find((d) => d.speaker === "a")?.focus).toBe(
        "maleta",
      );
    },
  );

  it(
    "tells the orchestrator who spoke " + "last and whether they asked",
    async () => {
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({ narration: "", speakers: ["a"], goal: "open" }),
        )
        .on("character", JSON.stringify({ say: "Sí.", gesture: "" }));
      let st = scene([persona("a", "A"), persona("b", "B")]);
      st = {
        ...st,
        transcript: [
          { id: "q", speaker: "b", say: "¿La llave de qué?", did: "", atMs: 1 },
        ],
      };
      await resolveTurn(input(llm, st, "la del sótano"));
      expect(llm.promptsFor("orchestrator").join()).toMatch(
        /Last to speak to the player: B \(b\) — who asked them something/,
      );
    },
  );
});

describe("a gloss outage keeps its reason", () => {
  it(
    "carries the fault, " + "not a boolean — the cause is the informative part",
    async () => {
      // This path used to reduce the failure to `failed: true`, so the learner
      // was told "word tracking is unavailable" (which they could already see)
      // and never which of out-of-credit, rejected key or provider outage it
      // was. That is the same reason-destroying shape planScene had.
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", JSON.stringify({ say: "Sí.", do: "" }));
      const boom = new ApiError(
        502,
        "HTTP 502",
        "https://x.test/v2/gloss",
        "out of credit",
        "cloud.ai",
        "ai_credit_exhausted",
      );
      let n = 0;
      const r = await resolveTurn({
        state: scene([persona("agent", "L")]),
        act: { mode: "speech", text: "Hola" },
        settings,
        ports: {
          llm,
          gloss: { line: () => Promise.reject(boom) },
          now: () => 0,
          id: () => `l-${++n}`,
        },
      });
      expect(r.glossFault).not.toBeNull();
      // The cause the cloud named, not this layer's description of it.
      expect(r.glossFault?.chain().map((f) => f.code)).toContain(
        "ai_credit_exhausted",
      );
      // And the beat still happened.
      expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe("Sí.");
    },
  );

  it("is null when every lookup worked", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "Sí.", gesture: "" }));
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "L")]), "Hola"),
    );
    expect(r.glossFault).toBeNull();
  });
});

describe("a language without spaces", () => {
  it("lets the server segment, and counts what it finds", async () => {
    // Splitting Japanese on non-letters sent whole clauses, each of them
    // `untokenized`: no labels and a word counter stuck at 0.
    const gloss = new FakeGloss({ パスポート: "パスポート" }, {}, 0.8);
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({ narration: "", speakers: ["agent"], goal: "open" }),
      )
      .on(
        "character",
        JSON.stringify({
          say: "すみません、パスポートを見せてください。",
          do: "",
        }),
      );
    const base = scene([persona("agent", "ゆき")]);
    const state: SceneState = {
      ...base,
      lang: "ja",
      coverage: { lexicon: ["パスポート"], surfaced: {} },
    };
    let n = 0;
    const r = await resolveTurn({
      state,
      act: { mode: "speech", text: "こんにちは" },
      settings: { ...settings, targetLangName: "Japanese" },
      ports: {
        llm,
        gloss: gloss as unknown as ScenePorts["gloss"],
        now: () => 1000,
        id: () => `line-${++n}`,
      },
    });
    expect(gloss.requests.length).toBeGreaterThan(0);
    expect(gloss.requests.every((q) => q.words === undefined)).toBe(true);
    const said = r.beats.find((b) => b.speaker === "agent");
    expect(r.glossed[said?.id ?? ""]?.map((w) => w.lemma)).toContain(
      "パスポート",
    );
  });
});
