// The beat contract: what is detected, what is asked for, what is repaired.

import { describe, expect, it } from "vitest";
import { problems, repair, repairAsk, reportsSpeech } from "./shape";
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
      codes(reply({ say: "", did: 'María frunce el ceño y dice, "¿Podría repetir?"' })),
    ).toContain("dialogue_in_action");
  });

  it("catches a script attribution in speech", () => {
    expect(codes(reply({ say: "María: Buenos días." }))).toContain("attribution_in_speech");
  });

  it("does not mistake an ordinary colon for an attribution", () => {
    // "I'll tell you one thing: I can't." A false positive costs a round trip
    // AND teaches the model to mangle a line that was fine.
    expect(codes(reply({ say: "Te digo una cosa: no puedo hacerlo." }))).toEqual([]);
    expect(codes(reply({ say: "Son las 10:15." }))).toEqual([]);
  });

  it("catches a stage direction wearing speech", () => {
    expect(codes(reply({ say: "*se encoge de hombros* No sé." }))).toContain(
      "narration_in_speech",
    );
    expect(codes(reply({ say: "Claro. (she smiles)" }))).toContain("narration_in_speech");
  });

  it("catches speech reported in the action field", () => {
    expect(codes(reply({ did: "repeats the instruction more slowly" }))).toContain(
      "reported_speech",
    );
    expect(codes(reply({ did: "explains that the desk is closed" }))).toContain("reported_speech");
    // A body is a body.
    expect(codes(reply({ did: "points to the sign and hands over a form" }))).toEqual([]);
  });

  it("catches an exchange played out in one beat", () => {
    expect(
      codes(reply({ say: 'María: "¿Sí?"\nCliente: "Nada."' })),
    ).toContain("multiple_turns");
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

  it("needs BOTH signals — the noun alone is not speech either", () => {
    // "the instruction" appears here with no verb of speaking; a body can
    // point at an instruction without uttering it.
    expect(reportsSpeech("points at the instruction on the screen")).toBe(false);
  });
});

describe("repair", () => {
  it("lifts dialogue out of the action field and closes the seam", () => {
    const out = repair(
      reply({ say: "", did: 'María frunce el ceño y dice, "¿Podría repetir, por favor?"' }),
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

  it("removes dialogue duplicated into the direction, keeping the real line", () => {
    const out = repair(
      reply({ say: "Vale, un momento.", did: 'she says "Vale, un momento." and turns away' }),
    );
    expect(out.say).toBe("Vale, un momento.");
    // "she says" goes too — it reports speech, which is a fault of its own.
    // What is left is the half that describes a body.
    expect(out.did).toBe("turns away");
  });

  it("deletes reported speech, keeping the rest of the direction", () => {
    // Observed: "furrows his brow, points to the sign, and repeats the
    // instruction more slowly, emphasizing that you should place the passport
    // in your bag" — the line arrives before it is spoken, in the wrong
    // language, and the reply lands with nothing left to say.
    const out = repair(
      reply({
        say: "Póngalo en su bolso.",
        did: "furrows his brow, points to the boarding gate sign, and repeats the instruction more slowly",
      }),
    );
    expect(out.did).toBe("furrows his brow, points to the boarding gate sign");
  });

  it("keeps a direction whose verbs are about a body, not a mouth", () => {
    const r = reply({ say: "Aquí.", did: "points to the sign and shows the form" });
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
    expect(repair(reply({ say: "María: Buenos días." })).say).toBe("Buenos días.");
  });

  it("MOVES an action out of speech rather than deleting it", () => {
    // It is real information in the wrong field. Deleting it would lose the
    // beat's only physical detail.
    const out = repair(reply({ say: "*se encoge de hombros* No sé.", did: "" }));
    expect(out.say).toBe("No sé.");
    expect(out.did).toBe("se encoge de hombros");
  });

  it("appends a lifted action to a direction that already exists", () => {
    const out = repair(reply({ say: "Claro. (she smiles)", did: "she looks up" }));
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
