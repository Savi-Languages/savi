// The beat contract: what is detected, what is asked for, what is repaired.

import { describe, expect, it } from "vitest";
import { GESTURE_MAX_WORDS } from "./character";
import {
  REPORTING_CLAUSE,
  SPEECH_OBJECT,
  SPEECH_VERB,
  namesOwnActor,
  ownName,
  problems,
  repair,
  repairAsk,
  reportsSpeech,
} from "./shape";
import type { CharacterReply } from "./character";

const reply = (over: Partial<CharacterReply> = {}): CharacterReply => ({
  say: "¿Tiene equipaje?",
  did: "she looks up from the screen",
  didFirst: false,
  ...over,
});

const codes = (r: CharacterReply, withinBudget = true) =>
  problems(r, { withinBudget }).map((p) => p.code);

describe("problems", () => {
  it("passes a well-formed beat", () => {
    expect(codes(reply())).toEqual([]);
    // And a pure action beat, which is legitimate: a character can just act.
    expect(codes(reply({ say: "", did: "she shakes her head" }))).toEqual([]);
  });

  it("catches the whole beat narrated into the action field", () => {
    // The one seen in the field: the line was never spoken, never glossed,
    // never counted, and rendered in the wrong language.
    expect(
      codes(
        reply({
          say: "",
          did: 'María frunce el ceño y dice, "¿Podría repetir?"',
        }),
      ),
    ).toContain("dialogue_in_action");
  });

  it("catches a script attribution in speech", () => {
    expect(codes(reply({ say: "María: Buenos días." }))).toContain(
      "attribution_in_speech",
    );
  });

  it("does not mistake an ordinary colon for an attribution", () => {
    // "I'll tell you one thing: I can't." A false positive costs a round trip
    // AND teaches the model to mangle a line that was fine.
    expect(
      codes(reply({ say: "Te digo una cosa: no puedo hacerlo." })),
    ).toEqual([]);
    expect(codes(reply({ say: "Son las 10:15." }))).toEqual([]);
  });

  it("catches a stage direction wearing speech", () => {
    expect(codes(reply({ say: "*se encoge de hombros* No sé." }))).toContain(
      "narration_in_speech",
    );
    expect(codes(reply({ say: "Claro. (she smiles)" }))).toContain(
      "narration_in_speech",
    );
  });

  it("catches speech reported in the action field", () => {
    expect(
      codes(reply({ did: "repeats the instruction more slowly" })),
    ).toContain("reported_speech");
    expect(codes(reply({ did: "explains that the desk is closed" }))).toContain(
      "reported_speech",
    );
    // A body is a body.
    expect(
      codes(reply({ did: "points to the sign and hands over a form" })),
    ).toEqual([]);
  });

  it("catches an exchange played out in one beat", () => {
    expect(codes(reply({ say: 'María: "¿Sí?"\nCliente: "Nada."' }))).toContain(
      "multiple_turns",
    );
  });

  it("folds length in, so one retry fixes everything at once", () => {
    const found = codes(reply({ say: "María: hola" }), false);
    expect(found).toContain("attribution_in_speech");
    expect(found).toContain("too_long");
  });

  it("names each fault in the retry, without restating the rules", () => {
    // The rules were already in the prompt the model just broke; repeating
    // them louder is not a mechanism.
    const ask = repairAsk(problems(reply({ say: "", did: '"¿Qué?"' })));
    expect(ask).toContain("quotation marks");
    expect(ask).toMatch(/same JSON object/i);
  });
});

describe("reportsSpeech", () => {
  it("keeps a body doing something, even with a speech verb in it", () => {
    // The founder's example, and its family. A speech verb is necessary
    // evidence and never sufficient: these are verbs that CAN report speech,
    // and treating a hit as proof deleted five real directions out of five.
    for (const body of [
      "repeats his hand-pointing",
      "answers with a nod",
      "adds a stamp to the form",
      "states the form on the counter",
      "repeats the gesture",
      "points to the sign and shows the form",
    ]) {
      expect(reportsSpeech(body), body).toBe(false);
    }
  });

  it("catches speech that is actually being reported", () => {
    for (const speech of [
      "explains that you should place the passport in your bag",
      "asks if you need a library card",
      "repeats the instruction more slowly",
      "tells him to wait",
      "answers the question",
    ]) {
      expect(reportsSpeech(speech), speech).toBe(true);
    }
  });

  it("keeps a hand doing paperwork", () => {
    // The noun bank had the verb list's own mistake one level down: `name`,
    // `address`, `price`, `number`, `details` can be uttered and are just as
    // often WRITTEN. Paired with "adds", each deleted a hand filling a form.
    for (const paperwork of [
      "adds the number to the form",
      "adds the price to the total",
      "adds her name to the list",
      "adds the details to the record",
      "writes the address and adds a stamp",
    ]) {
      expect(reportsSpeech(paperwork), paperwork).toBe(false);
    }
  });

  it("catches a wh-clause hung off a speech verb", () => {
    // The closed class English uses to hang a reported clause off a verb of
    // speaking. Leaving the wh-words out let "María knocks on your door,
    // asking what's happening" through — her line delivered as English prose,
    // never spoken, never glossed, never counted.
    for (const speech of [
      "asking what's happening",
      "asks where the exit is",
      "explains how the form works",
      "tells you why the desk is closed",
    ]) {
      expect(reportsSpeech(speech), speech).toBe(true);
    }
  });

  it("still keeps a hand doing paperwork, wh-words and all", () => {
    // The wh-words needed a speech VERB beside them; these have none.
    for (const body of [
      "points at where the queue starts",
      "writes down when the flight leaves",
      "shows you which door to use",
    ]) {
      expect(reportsSpeech(body), body).toBe(false);
    }
  });

  it("needs BOTH signals — the noun alone is not speech either", () => {
    // "the instruction" appears here with no verb of speaking; a body can
    // point at an instruction without uttering it.
    expect(reportsSpeech("points at the instruction on the screen")).toBe(
      false,
    );
  });
});

describe("the gesture's shape", () => {
  const MARIA = { speakerName: "María", withinBudget: true };

  it("catches the sentence that prompted the restructure, twice over", () => {
    // "María asks you to hand over any form of identification and the required
    // documents for the procedure." It names its actor AND runs to sixteen
    // words — both of which are the SHAPE being wrong, which is checkable
    // without any list of what may not be said.
    const found = problems(
      reply({
        say: "",
        did:
          "María asks you to hand over any form of identification and the " +
          "required documents for the procedure",
      }),
      MARIA,
    ).map((p) => p.code);
    expect(found).toContain("named_actor");
    expect(found).toContain("gesture_too_long");
  });

  it("passes a real gesture, which has no subject and is short", () => {
    for (const good of [
      "looks up from the screen",
      "hands over a form",
      "points at the sign behind her",
      "points at the sign then turns back to the screen",
    ]) {
      expect(problems(reply({ did: good }), MARIA), good).toEqual([]);
    }
  });

  it(
    "reads its own name anywhere in the gesture as a fault, and tells the " +
      "two apart",
    () => {
      // This used to assert that "hands the form to María" was fine for María —
      // "a body doing something TO somebody". But the somebody is herself.
      // Observed live: Martín's spawn wrote "reaches toward Martín's shoulder"
      // and answered as the neighbour. A name in object position is not
      // narration; it is somebody else's gesture.
      expect(ownName("hands the form to María", "María")).toBe("mention");
      expect(ownName("reaches toward Martín's shoulder", "Martín")).toBe(
        "mention",
      );
      expect(ownName("María hands the form over", "María")).toBe("subject");
      // Punctuation and case do not hide it.
      expect(ownName("María, still typing, nods", "María")).toBe("subject");
      expect(ownName("maría nods", "María")).toBe("subject");
      // Somebody else's name is fine, and so is a name inside a longer word.
      expect(ownName("hands the form to Rosa", "María")).toBeNull();
      expect(ownName("waves at Mariana", "Ana")).toBeNull();
      expect(namesOwnActor("María nods", "María")).toBe(true);
    },
  );

  it(
    "strips the name, " +
      "leaving the verb phrase that was inside the sentence",
    () => {
      const out = repair(
        reply({ say: "Sí.", did: "María looks up from the screen" }),
        MARIA,
      );
      expect(out.did).toBe("looks up from the screen");
    },
  );

  it("drops a gesture that was somebody else's", () => {
    // Nothing to salvage: "reaches toward Martín's shoulder" is not a thing
    // Martín's body did. The line stays — the retry was its chance.
    const out = repair(
      reply({ say: "Sí, vamos.", did: "reaches toward Martín's shoulder" }),
      {
        speakerName: "Martín",
      },
    );
    expect(out.did).toBe("");
    expect(out.say).toBe("Sí, vamos.");
  });

  it("asks the model to answer as itself when it slipped", () => {
    const found = problems(
      reply({ say: "Sí, vamos.", did: "reaches toward Martín's shoulder" }),
      {
        speakerName: "Martín",
        withinBudget: true,
      },
    );
    expect(found.map((f) => f.code)).toContain("named_actor");
    expect(repairAsk(found)).toMatch(/you ARE Martín/);
  });

  it("strips the name and then the reported speech under it", () => {
    // The cascade: without a subject the remainder is "asks you to hand over
    // your documents", which step 3 already knows how to delete.
    const out = repair(
      reply({ say: "", did: "María asks you to hand over your documents" }),
      MARIA,
    );
    expect(out.did).toBe("");
  });

  it("bounds the gesture as a phrase, not a sentence", () => {
    const long = Array.from(
      { length: GESTURE_MAX_WORDS + 1 },
      () => "step",
    ).join(" ");
    expect(problems(reply({ did: long }), MARIA).map((p) => p.code)).toContain(
      "gesture_too_long",
    );
  });
});

describe("repair", () => {
  it("lifts dialogue out of the action field and closes the seam", () => {
    const out = repair(
      reply({
        say: "",
        did: 'María frunce el ceño y dice, "¿Podría repetir, por favor?"',
      }),
    );
    expect(out.say).toBe("¿Podría repetir, por favor?");
    expect(out.did).toBe("María frunce el ceño y dice");
  });

  it("drops a direction that was only a speech verb", () => {
    expect(repair(reply({ say: "", did: 'says, "Vale."' }))).toMatchObject({
      say: "Vale.",
      did: "",
    });
  });

  it(
    "removes dialogue duplicated into the direction, " +
      "keeping the real line",
    () => {
      const out = repair(
        reply({
          say: "Vale, un momento.",
          did: 'she says "Vale, un momento." and turns away',
        }),
      );
      expect(out.say).toBe("Vale, un momento.");
      // "she says" goes too — it reports speech, which is a fault of its own.
      // What is left is the half that describes a body.
      expect(out.did).toBe("turns away");
    },
  );

  it("deletes reported speech, keeping the rest of the direction", () => {
    // Observed: "furrows his brow, points to the sign, and repeats the
    // instruction more slowly, emphasizing that you should place the passport
    // in your bag" — the line arrives before it is spoken, in the wrong
    // language, and the reply lands with nothing left to say.
    const out = repair(
      reply({
        say: "Póngalo en su bolso.",
        did:
          "furrows his brow, points to the boarding gate sign, and " +
          "repeats the instruction more slowly",
      }),
    );
    expect(out.did).toBe("furrows his brow, points to the boarding gate sign");
  });

  it("keeps a direction whose verbs are about a body, not a mouth", () => {
    const r = reply({
      say: "Aquí.",
      did: "points to the sign and shows the form",
    });
    expect(repair(r).did).toBe("points to the sign and shows the form");
  });

  it("does not delete a repeated GESTURE", () => {
    // Same verb as "repeats the instruction"; the noun is the whole
    // difference, and getting it wrong silently destroys the beat's only
    // physical detail.
    const r = reply({ say: "Por allí.", did: "repeats his hand-pointing" });
    expect(repair(r).did).toBe("repeats his hand-pointing");
  });

  it("strips a script attribution", () => {
    expect(repair(reply({ say: "María: Buenos días." })).say).toBe(
      "Buenos días.",
    );
  });

  it("MOVES an action out of speech rather than deleting it", () => {
    // It is real information in the wrong field. Deleting it would lose the
    // beat's only physical detail.
    const out = repair(
      reply({ say: "*se encoge de hombros* No sé.", did: "" }),
    );
    expect(out.say).toBe("No sé.");
    expect(out.did).toBe("se encoge de hombros");
  });

  it("appends a lifted action to a direction that already exists", () => {
    const out = repair(
      reply({ say: "Claro. (she smiles)", did: "she looks up" }),
    );
    expect(out.say).toBe("Claro.");
    expect(out.did).toBe("she looks up; she smiles");
  });

  it("leaves an honest beat exactly as it was", () => {
    const r = reply();
    expect(repair(r)).toEqual(r);
  });

  it("leaves an apostrophe alone", () => {
    // `l'avion` is not a quotation.
    const r = reply({ say: "", did: "il attend près de l'avion" });
    expect(repair(r)).toEqual(r);
  });

  it("is idempotent — repairing a repaired beat changes nothing", () => {
    const once = repair(reply({ say: "María: *asiente* Sí.", did: "" }));
    expect(repair(once)).toEqual(once);
  });

  it("leaves nothing the contract would still reject", () => {
    // The point of layer 3: whatever the model sent, what renders is clean.
    for (const bad of [
      reply({ say: "", did: 'ella dice, "Son treinta euros."' }),
      reply({ say: "María: *asiente* Sí, claro.", did: "" }),
      reply({ say: "Vale. (she nods)", did: "she waits" }),
    ]) {
      expect(problems(repair(bad), { withinBudget: true })).toEqual([]);
    }
  });
});

// ── The detectors are built, not written ────────────────────────────────────
//
// Three of these were single regex LITERALS of up to 403 characters, which is
// not a line anyone can read and not a line that can be wrapped either: a
// regex literal takes no continuation. They are `new RegExp` over an
// alternation list now, and these tests pin the compiled pattern against the
// literal each one replaced — so the restructuring cannot have changed what
// they match.

describe("the speech detectors, as compiled", () => {
  it("SPEECH_VERB is the literal it replaced", () => {
    expect(SPEECH_VERB.source).toBe(
      "\\b(say|says|said|saying|ask|asks|asked|asking|tell|tells|told|" +
        "telling|explain|explains|explained|explaining|repeat|repeats|" +
        "repeated|repeating|reply|replies|replied|replying|answer|answers|" +
        "answered|answering|mention|mentions|mentioned|mentioning|add|adds|" +
        "added|adding|state|states|stated|stating|insist|insists|insisted|" +
        "insisting|emphasise|emphasises|emphasize|emphasizes|emphasizing|" +
        "emphasising)\\b",
    );
    expect(SPEECH_VERB.flags).toBe("i");
  });

  it("REPORTING_CLAUSE is the literal it replaced", () => {
    expect(REPORTING_CLAUSE.source).toBe(
      "\\b(that|if|whether|what|whats|where|when|why|who|whom|whose|which|" +
        "how)\\b|\\bto\\s+(?!the|a|an|his|her|their|its|my|your|our|one|" +
        "another|each|both)\\p{Ll}+\\b",
    );
    expect(REPORTING_CLAUSE.flags).toBe("u");
  });

  it("SPEECH_OBJECT is the literal it replaced", () => {
    expect(SPEECH_OBJECT.source).toBe(
      "\\b(instruction|instructions|question|questions|explanation|warning|" +
        "apology|greeting|remark|remarks|comment|comments|announcement|" +
        "words|sentence|phrase)\\b",
    );
    expect(SPEECH_OBJECT.flags).toBe("i");
  });
});
