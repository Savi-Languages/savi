import {
  orchestratorOk,
  input,
  scene,
  persona,
  ports,
} from "./beat.testFixtures";
import { describe, expect, it } from "vitest";
import { resolveTurn } from "./beat";
import { FakeLlm } from "./testing/fakeLlm";
import type { TranscriptLine } from "./types";
import { NARRATOR, PLAYER } from "./types";
import { ApiError } from "../api";

describe("resolveTurn", () => {
  it(
    "retries ONCE when the beat breaks its shape, " + "and keeps the fix",
    async () => {
      // The whole beat narrated into `do`, dialogue and all — the failure seen
      // in the field. The line would otherwise never be spoken, never glossed,
      // never counted, and would render in the wrong language.
      const llm = new FakeLlm().on("orchestrator", orchestratorOk).on(
        "character",
        JSON.stringify({
          say: "",
          do: 'María frunce el ceño y dice, "¿Podría repetir?"',
        }),
        JSON.stringify({ say: "¿Podría repetir?", do: "frunce el ceño" }),
      );
      const r = await resolveTurn(
        input(llm, scene([persona("agent", "Lucía")]), "Hola"),
      );

      const retries = llm.labels().filter((l) => l.endsWith(":retry"));
      expect(retries).toHaveLength(1);
      const spoken = r.beats.find((b) => b.speaker === "agent");
      expect(spoken?.say).toBe("¿Podría repetir?");
      expect(spoken?.did).toBe("frunce el ceño");
    },
  );

  it(
    "tells the model what was actually wrong, " + "not the rules again",
    async () => {
      // The rules were already in the prompt it just broke.
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on(
          "character",
          JSON.stringify({ say: "María: Hola.", do: "" }),
          JSON.stringify({ say: "Hola.", do: "" }),
        );
      await resolveTurn(input(llm, scene([persona("agent", "Lucía")]), "Hola"));
      const ask = llm.promptsFor("character:agent:retry").join("\n");
      expect(ask).toMatch(/name and a colon/i);
    },
  );

  it("spends no retry on a well-formed beat", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on(
        "character",
        JSON.stringify({ say: "¿Tiene equipaje?", do: "she looks up" }),
      );
    await resolveTurn(input(llm, scene([persona("agent", "Lucía")]), "Hola"));
    expect(llm.labels().filter((l) => l.endsWith(":retry"))).toHaveLength(0);
  });

  it("repairs anyway when the retry breaks the contract too", async () => {
    // A retry is a chance, not a guarantee. Layer 3 is what the learner is
    // actually protected by — and it must not turn into a retry loop.
    const bad = JSON.stringify({
      say: "",
      do: 'ella dice, "Son treinta euros."',
    });
    const alsoBad = JSON.stringify({
      say: "Lucía: *asiente* Son treinta.",
      do: "",
    });
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", bad, alsoBad);
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "Lucía")]), "¿Cuánto?"),
    );

    expect(llm.labels().filter((l) => l.endsWith(":retry"))).toHaveLength(1);
    const spoken = r.beats.find((b) => b.speaker === "agent");
    // The first reply is kept (the retry was not better) and repaired.
    expect(spoken?.say).toBe("Son treinta euros.");
    expect(spoken?.say).not.toContain('"');
  });

  it("does not render a JSON object as if it were a line", async () => {
    // A reply that is valid JSON and simply empty has failed on its own terms.
    // Taking it as prose would put {"say":"","do":""} on screen and speak it.
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on(
        "character",
        JSON.stringify({ say: "", do: "" }),
        JSON.stringify({ say: "", do: "" }),
      );
    const seen: TranscriptLine[] = [];
    await expect(
      resolveTurn(input(llm, scene([persona("agent", "Lucía")]), "Hola"), (l) =>
        seen.push(l),
      ),
    ).rejects.toMatchObject({ code: "ai_reply_unusable" });
    // Nobody answered, so the turn fails with the reason — it is not
    // presented as a beat — and nothing JSON-shaped ever reached the screen.
    expect(seen.find((b) => b.speaker === "agent")).toBeUndefined();
  });

  it("never lets a turn produce nothing at all", async () => {
    // The second stall: a lone "do" on the first turn, orchestrator answering
    // with neither narration nor speakers. "An action nobody reacts to is a
    // legitimate beat" is only true when the orchestrator NARRATED it.
    const llm = new FakeLlm()
      .on(
        "orchestrator",
        JSON.stringify({ narration: "", speakers: [], goal: "open" }),
      )
      .on("character", JSON.stringify({ say: "¿Sí?", do: "" }));
    const r = await resolveTurn(
      input(
        llm,
        scene([persona("agent", "Lucía")]),
        "hand over the form",
        "action",
      ),
    );
    expect(r.beats.filter((b) => b.speaker !== PLAYER)).not.toHaveLength(0);
  });

  it("survives a orchestrator reply it cannot parse", async () => {
    // A failed parse lands in the same place as an empty answer — narration
    // and speakers both default to nothing — so it stalled identically.
    const llm = new FakeLlm()
      .on("orchestrator", "sorry, I can't help with that")
      .on("character", JSON.stringify({ say: "¿Sí?", do: "" }));
    const r = await resolveTurn(
      input(
        llm,
        scene([persona("agent", "Lucía")]),
        "hand over the form",
        "action",
      ),
    );
    expect(r.beats.filter((b) => b.speaker !== PLAYER)).not.toHaveLength(0);
  });

  it(
    "retries once when a beat blows the budget, " + "and keeps the shorter one",
    async () => {
      const long = JSON.stringify({
        say: `${"palabra ".repeat(60).trim()}.`,
        do: "",
      });
      const short = JSON.stringify({ say: "Su pasaporte.", do: "" });
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", long, short);
      const r = await resolveTurn(
        input(llm, scene([persona("agent", "L")]), "Hola"),
      );
      expect(llm.labels()).toContain("character:agent:retry");
      expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe(
        "Su pasaporte.",
      );
    },
  );

  it(
    "truncates when even the retry is too long, " +
      "rather than shipping a wall",
    async () => {
      const long = JSON.stringify({ say: "Uno. Dos. Tres. Cuatro.", do: "" });
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", long);
      const r = await resolveTurn(
        input(llm, scene([persona("agent", "L")]), "Hola"),
      );
      expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe("Uno. Dos.");
    },
  );

  it(
    "keeps a prose reply rather than " + "losing the scene's momentum",
    async () => {
      // Asymmetric with the scene brief, which fails hard: a line that came
      // back as prose is still a usable line.
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", "Su pasaporte, por favor.");
      const r = await resolveTurn(
        input(llm, scene([persona("agent", "L")]), "Hola"),
      );
      expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe(
        "Su pasaporte, por favor.",
      );
    },
  );

  it("survives a orchestrator reply that is not JSON at all", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", "I'm not sure what to do here.")
      .on("character", JSON.stringify({ say: "¿Perdón?", do: "" }));
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "L")]), "Hola"),
    );
    expect(r.goal).toBe("open");
    expect(r.beats.find((b) => b.speaker === "agent")?.say).toBe("¿Perdón?");
  });
});

describe("diagnostics", () => {
  it(
    "records what happened inside each character call, " + "without any text",
    async () => {
      // A stored transcript cannot say WHY a line carried no words — the model
      // declined them, or the gate rewrote a line that had them. This can.
      const llm = new FakeLlm()
        .on("orchestrator", orchestratorOk)
        .on("character", JSON.stringify({ say: "Claro.", gesture: "" }));
      const st = scene([persona("agent", "Lucía")]);
      const r = await resolveTurn(
        input(
          llm,
          { ...st, coverage: { lexicon: ["maleta", "vuelo"], surfaced: {} } },
          "Hola",
        ),
      );
      expect(r.diagnostics).toHaveLength(1);
      const d = r.diagnostics[0];
      expect(d.speaker).toBe("agent");
      expect(d.offered).toBe(2);
      expect(d.faults).toEqual([]);
      expect(d.retried).toBe(false);
      expect(d.tooHard).toBe(false);
      expect(Object.keys(d).sort()).toEqual([
        "faults",
        "hits",
        "model",
        "offered",
        "provider",
        "retried",
        "simplified",
        "speaker",
        "tooHard",
      ]);
      expect(d.provider).toBe("fake");
    },
  );

  it("records what the prompt cache did, when the provider said", async () => {
    // Zero on every call is the signature of a marker below the model's
    // minimum prefix — every Haiku 4.5 call, unseen, until this existed.
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "Claro.", gesture: "" }));
    const withUsage: typeof llm.complete = async (req) => ({
      ...(await FakeLlm.prototype.complete.call(llm, req)),
      usage: {
        inputTokens: 400,
        outputTokens: 30,
        cacheReadTokens: 1300,
        cacheWriteTokens: 0,
      },
    });
    const st = scene([persona("agent", "Lucía")]);
    const r = await resolveTurn({
      ...input(llm, st, "Hola"),
      ports: { ...ports(llm), llm: { complete: withUsage } },
    });
    expect(r.diagnostics[0].cacheRead).toBe(1300);
    expect(r.diagnostics[0].cacheWrite).toBe(0);
  });

  it("notes the faults and whether the retry won", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on(
        "character",
        JSON.stringify({ say: "Sí.", gesture: "Lucía looks up" }),
        JSON.stringify({ say: "Sí.", gesture: "looks up" }),
      );
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "Lucía")]), "Hola"),
    );
    expect(r.diagnostics[0].faults).toContain("named_actor");
    expect(r.diagnostics[0].retried).toBe(true);
  });
});

describe("a turn always produces a beat, or says why not", () => {
  it(
    "does not let the fast path answer " + "from a room the speaker left",
    async () => {
      // The orchestrator moves the learner upstairs, alone. The character's
      // line was written in parallel, before anyone knew — and used to be
      // emitted anyway.
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({
            narration: "You climb to the third floor.",
            speakers: [],
            present: [],
            goal: "open",
          }),
        )
        .on("character", JSON.stringify({ say: "¡Espera!", do: "" }));
      const r = await resolveTurn(
        input(llm, scene([persona("agent", "Lucía")]), "Voy arriba"),
      );
      expect(r.beats.find((b) => b.speaker === "agent")).toBeUndefined();
      expect(r.beats.some((b) => b.speaker === NARRATOR)).toBe(true);
      expect(r.diagnostics).toHaveLength(0);
    },
  );

  it("survives an optional retry failing", async () => {
    // The shape retry is optional: a 429 on it must not cost the line that
    // was already written.
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", JSON.stringify({ say: "Lucía: ¿Su pasaporte?", do: "" }))
      .failWhen(
        (r) => (r.label ?? "").endsWith(":retry"),
        new ApiError(429, "rate limited"),
      );
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "Lucía")]), "Hola"),
    );
    expect(llm.labels().some((l) => l.endsWith(":retry"))).toBe(true);
    expect(r.beats.find((b) => b.speaker === "agent")?.say).toContain(
      "pasaporte",
    );
  });

  it("never shows a reply the token budget cut off as JSON", async () => {
    const llm = new FakeLlm()
      .on("orchestrator", orchestratorOk)
      .on("character", '{"say": "Hola, ¿qué tal? Bienvenido a la ofi');
    const r = await resolveTurn(
      input(llm, scene([persona("agent", "Lucía")]), "Hola"),
    );
    const said = r.beats.find((b) => b.speaker === "agent")?.say ?? "";
    expect(said).toBe("Hola, ¿qué tal?");
    expect(said).not.toContain("{");
  });

  it(
    "asks the default responder when " + "the named speaker had nothing",
    async () => {
      const llm = new FakeLlm()
        .on(
          "orchestrator",
          JSON.stringify({ narration: "", speakers: ["agent"], goal: "open" }),
        )
        .on(
          "character",
          JSON.stringify({ reply: "wrong key" }),
          JSON.stringify({ say: "¿Sí?", do: "" }),
        );
      const r = await resolveTurn(
        input(
          llm,
          scene([persona("agent", "Lucía"), persona("b", "Ana")]),
          "Hola",
        ),
      );
      expect(r.beats.filter((b) => b.speaker !== PLAYER)).toHaveLength(1);
    },
  );
});
