import { brief, plannerInput, ports } from "./scene.testFixtures";
import { describe, expect, it } from "vitest";
import type { ScenePorts } from "./beat";
import { planScene, sceneFrom } from "./scene";
import { FakeLlm } from "./testing/fakeLlm";
import type { SceneBrief } from "./types";
import { NARRATOR, PLAYER } from "./types";

describe("planScene", () => {
  it("builds a scene and opens it with a orchestrator beat", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(brief));
    const state = (await planScene(plannerInput, ports(llm), "es"))!;
    expect(state.brief.title).toBe("Check-in");
    expect(state.transcript).toHaveLength(1);
    expect(state.transcript[0].speaker).toBe(NARRATOR);
    expect(state.transcript[0].did).toContain("You reach the counter");
    // Every character starts having witnessed the opening.
    expect(state.cast.channels.agent).toHaveLength(1);
    expect(state.cast.channels[PLAYER]).toHaveLength(1);
  });

  it("retries once on an unusable brief, then gives up", async () => {
    const llm = new FakeLlm().on("planner", "not json", JSON.stringify(brief));
    expect(await planScene(plannerInput, ports(llm), "es")).not.toBeNull();
    expect(llm.labels().filter((l) => l === "planner")).toHaveLength(2);

    // Giving up now says WHY — it used to return null and the reason died.
    const hopeless = new FakeLlm().on("planner", "nope");
    await expect(
      planScene(plannerInput, ports(hopeless), "es"),
    ).rejects.toMatchObject({
      code: "brief_unparsable",
    });
  });

  it("starts coverage from the brief's targets and lexicon", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(brief));
    const state = (await planScene(plannerInput, ports(llm), "es"))!;
    expect(state.coverage.lexicon).toEqual(["maleta"]);
    expect(state.coverage.surfaced).toEqual({});
  });
});

describe("the goal's budget", () => {
  const wordy = {
    ...brief,
    goal:
      "Get the building manager to understand that you smell gas and " +
      "need an evacuation or emergency technician NOW, not tomorrow, not " +
      "after a form, and certainly not after a phone call to somebody else " +
      "entirely.",
  };

  it(
    "retries once when the goal is a paragraph, " + "and keeps the shorter one",
    async () => {
      // It sits in the header above every line of the scene, so a four-clause
      // goal is three rows of chrome over every beat.
      const short = {
        ...brief,
        goal: "Get the manager to evacuate the building now.",
      };
      const llm = new FakeLlm().on(
        "planner",
        JSON.stringify(wordy),
        JSON.stringify(short),
      );
      const state = (await planScene(plannerInput, ports(llm), "es"))!;
      expect(state.brief.goal).toBe(
        "Get the manager to evacuate the building now.",
      );
      expect(llm.labels().filter((l) => l.endsWith(":retry"))).toHaveLength(1);
    },
  );

  it("drops the extra sentence when the retry does not help", async () => {
    const twoSentence = {
      ...brief,
      goal:
        "Get the manager to evacuate the building now. Do not accept a " +
        "form or a phone call to somebody else instead.",
    };
    const llm = new FakeLlm().on(
      "planner",
      JSON.stringify(twoSentence),
      JSON.stringify(twoSentence),
    );
    const state = (await planScene(plannerInput, ports(llm), "es"))!;
    expect(state.brief.goal).toBe(
      "Get the manager to evacuate the building now.",
    );
  });

  it(
    "leaves a single over-long sentence alone, because there is nowhere to " +
      "cut",
    async () => {
      // The honest limit. A spoken line gets three defences because it can be
      // cut at a sentence boundary; a goal that is ONE 36-word sentence has no
      // boundary, and hacking it off mid-clause would read worse than the
      // length does. The retry is the lever here, and the prompt behind it.
      const llm = new FakeLlm().on(
        "planner",
        JSON.stringify(wordy),
        JSON.stringify(wordy),
      );
      const state = (await planScene(plannerInput, ports(llm), "es"))!;
      expect(state.brief.goal).toBe(wordy.goal);
    },
  );

  it("spends no retry on a goal that already reads at a glance", async () => {
    const llm = new FakeLlm().on("planner", JSON.stringify(brief));
    await planScene(plannerInput, ports(llm), "es");
    expect(llm.labels().filter((l) => l.endsWith(":retry"))).toHaveLength(0);
  });
});

describe("who is there at the opening", () => {
  it("delivers the opening only to those the planner put in the room", () => {
    const two: SceneBrief = {
      ...brief,
      cast: [
        {
          id: "jorge",
          name: "Jorge",
          role: "super",
          voice: "v",
          knows: "k",
          wants: "w",
        },
        {
          id: "mariana",
          name: "Mariana",
          role: "tenant",
          voice: "v",
          knows: "k",
          wants: "w",
        },
      ],
      present: ["jorge"],
    };
    const state = sceneFrom(two, "es", ports(new FakeLlm()));
    expect(state.present).toEqual(["jorge"]);
    expect(state.cast.channels.jorge).toHaveLength(1);
    expect(state.cast.channels.mariana).toHaveLength(0);
  });

  it("means everyone when the brief does not say", () => {
    const state = sceneFrom(brief, "es", ports(new FakeLlm()));
    expect(state.present).toEqual(["agent"]);
  });
});

describe("when a scene cannot be planned", () => {
  // The founder kept seeing "Couldn't build a scene just now — try again."
  // Four unrelated failures reached that one sentence, because planScene
  // returned `SceneState | null` and the reason died at the boundary.
  it(
    "says the planner's reply was not a usable scene, " + "and how many tries",
    async () => {
      const llm = new FakeLlm().on(
        "planner",
        "I'm sorry, I can't help with that",
      );
      await expect(
        planScene(plannerInput, ports(llm), "es"),
      ).rejects.toMatchObject({
        component: "chat.planner",
        code: "brief_unparsable",
        facts: { attempts: 2 },
      });
    },
  );

  it(
    "does not bury the provider's " + "own failure under a parse error",
    async () => {
      // An unscripted FakeLlm throws. That is a transport failure, and saying
      // "the planner's reply was not usable" about it would be a lie.
      const llm = new FakeLlm();
      await expect(
        planScene(plannerInput, ports(llm), "es"),
      ).rejects.toMatchObject({
        component: "chat.planner",
        code: "scene_unplannable",
      });
    },
  );

  it("keeps the whole chain, so the UI can show where it started", async () => {
    const llm = new FakeLlm();
    const f = await planScene(plannerInput, ports(llm), "es").catch((e) => e);
    expect(f.toText()).toContain("chat.planner/scene_unplannable");
    expect(f.detail).toBeTruthy();
  });
});

// ── A truncated brief is its own fault, with its own fix ─────────────────────
//
// Observed in a real session: `attempts=2 truncated=true replyChars=1622`, the
// JSON cut off mid-beat. 1622 characters is ~480 tokens against a 2500-token
// ceiling, so ~2000 tokens went to reasoning: `max_tokens` bounds thinking AND
// answer, and the planner is the largest answer in the feature. Two separate
// bugs sat in that one line of facts.

describe("planScene when the reply is cut off", () => {
  const cutOff = (text: string) => ({
    text,
    truncated: true,
    provider: "fake",
    model: "fake",
  });
  const halfBrief =
    '{"title":"Half a brief","setting":"x","goal":"y","opening":"z",' +
    '"cast":[{"id":"a","name":"A"}],"beats":[{"intent":"i","pull":["mal';

  it(
    "names running out of room, " + "not a reply that would not parse",
    async () => {
      // `brief_unparsable` sends a reader to the prompt. The fix here is a
      // token ceiling, and nothing about "not a usable scene" says so.
      const llm = { complete: async () => cutOff(halfBrief) };
      await expect(
        planScene(
          plannerInput,
          { ...ports(new FakeLlm()), llm } as ScenePorts,
          "es",
        ),
      ).rejects.toMatchObject({
        component: "chat.planner",
        code: "brief_truncated",
        facts: { truncated: true },
      });
    },
  );

  it("asks the second attempt for a SMALLER brief", async () => {
    // The retry used to send the identical request, so a ceiling that cut the
    // first reply cut the second one the same way: two expensive calls, one
    // answer, and `attempts=2` in the facts to show for it. A retry that
    // changes nothing is not a retry.
    const sent: string[] = [];
    const llm = {
      complete: async (req: { messages: { content: string }[] }) => {
        sent.push(req.messages.map((m) => m.content).join("\n"));
        return cutOff(halfBrief);
      },
    };
    await expect(
      planScene(
        plannerInput,
        { ...ports(new FakeLlm()), llm } as ScenePorts,
        "es",
      ),
    ).rejects.toMatchObject({ code: "brief_truncated" });
    expect(sent).toHaveLength(2);
    expect(sent[0]).not.toMatch(/ran out of room/i);
    expect(sent[1]).toMatch(/ran out of room/i);
  });

  it("takes the smaller brief when the second attempt fits", async () => {
    let call = 0;
    const llm = {
      complete: async () => {
        call += 1;
        return call === 1
          ? cutOff(halfBrief)
          : {
              text: JSON.stringify({
                title: "Smaller",
                setting: "a counter",
                goal: "ask for the thing",
                opening: "You are at the counter.",
                present: ["a"],
                cast: [
                  {
                    id: "a",
                    name: "A",
                    role: "clerk",
                    voice: "flat",
                    knows: "x",
                    wants: "y",
                  },
                ],
                beats: [{ intent: "the clerk looks up", pull: [] }],
                targets: [],
                lexicon: [],
              }),
              truncated: false,
              provider: "fake",
              model: "fake",
            };
      },
    };
    const scene = await planScene(
      plannerInput,
      { ...ports(new FakeLlm()), llm } as ScenePorts,
      "es",
    );
    expect(scene.brief.title).toBe("Smaller");
  });

  it(
    "carries the output token count, " + "so the next one diagnoses itself",
    async () => {
      // The whole point of the facts: "truncated" says it hit the ceiling and
      // `outputTokens` says how much of the ceiling the ANSWER got. A small
      // number against a large ceiling is reasoning eating the budget, and
      // there is no other way to tell that from a dashboard.
      const llm = {
        complete: async () => ({
          ...cutOff(halfBrief),
          usage: {
            inputTokens: 3200,
            outputTokens: 480,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        }),
      };
      await expect(
        planScene(
          plannerInput,
          { ...ports(new FakeLlm()), llm } as ScenePorts,
          "es",
        ),
      ).rejects.toMatchObject({ facts: { outputTokens: 480 } });
    },
  );
});
