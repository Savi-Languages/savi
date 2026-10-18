// The write-back contract, asserted literally.
//
// This is the piece most likely to regress invisibly: a wrong source string
// still posts, still returns 200, and quietly credits the wrong depth weight
// for months. So the exact strings are pinned here, and mirrored by
// savi-core's `bare_for_source_routes_every_chat_modality`.

import { describe, expect, it } from "vitest";
import type { GlossWord } from "../types";
import {
  autoGlossPayload,
  chatSource,
  npcHeardPayload,
  npcReadPayload,
  playerSpokenPayloads,
  tapGlossPayload,
  playerUnsplitPayload,
} from "./events";
import {
  ECHO_WINDOW_MS,
  productionModality,
  splitProduction,
  visibleLemmas,
} from "./echo";
import type { TranscriptLine } from "./types";
import { PLAYER } from "./types";

const line = (over: Partial<TranscriptLine> = {}): TranscriptLine => ({
  id: "l1",
  speaker: "agent",
  say: "¿Tiene una maleta?",
  did: "",
  atMs: 1_000_000,
  ...over,
});

const w = (word: string, lemma?: string): GlossWord => ({ word, lemma });

describe("chatSource", () => {
  it("is exactly what savi-core routes on", () => {
    expect(chatSource("read", "s1")).toBe("chat:read:s1");
    expect(chatSource("heard", "s1")).toBe("chat:heard:s1");
    expect(chatSource("spoken", "s1")).toBe("chat:spoken:s1");
    expect(chatSource("echo", "s1")).toBe("chat:echo:s1");
  });
});

describe("npc lines", () => {
  it("records showing and speaking as TWO separate encounters", () => {
    // The founder's rule: reading a sentence and hearing it are different
    // retrievals, and for a listening-first product the difference is the
    // product.
    const l = line();
    const read = npcReadPayload("es", "s1", l)!;
    const heard = npcHeardPayload("es", "s1", l, 1_005_000)!;

    expect(read.source).toBe("chat:read:s1");
    expect(heard.source).toBe("chat:heard:s1");
    expect(read.text).toBe(heard.text);
    // Neither sets an encounterContext: `bare` is the default, and the
    // modality rides on the source.
    expect(read.encounterContext).toBeUndefined();
    expect(heard.encounterContext).toBeUndefined();
  });

  it("stamps hearing at PLAY time, not at write time", () => {
    // In audio-first mode the two can be far apart, and the encounter should
    // record when the learner actually heard it.
    const l = line();
    expect(npcReadPayload("es", "s1", l)!.occurredAtMs).toBe(1_000_000);
    expect(npcHeardPayload("es", "s1", l, 1_030_000)!.occurredAtMs).toBe(
      1_030_000,
    );
  });

  it("posts nothing for a line with no speech", () => {
    const narration = line({
      speaker: "narrator",
      say: "",
      did: "She looks up.",
    });
    expect(npcReadPayload("es", "s1", narration)).toBeNull();
    expect(npcHeardPayload("es", "s1", narration, 0)).toBeNull();
  });
});

describe("learner production", () => {
  const visible = [{ lemma: "maleta", atMs: 1_000_000 }];

  it("records a recalled word as spoken and a copied one as echo", () => {
    const out = playerSpokenPayloads(
      "es",
      "s1",
      "Quiero facturar la maleta",
      [w("maleta"), w("facturar")],
      visible,
      1_010_000,
    );
    const bySource = Object.fromEntries(
      out.map((p) => [p.source, p.onlySurfaces]),
    );
    expect(bySource["chat:echo:s1"]).toEqual(["maleta"]);
    expect(bySource["chat:spoken:s1"]).toEqual(["facturar"]);
    // Both carry the whole sentence the words were said in.
    for (const p of out) expect(p.text).toBe("Quiero facturar la maleta");
  });

  it("never DROPS a production encounter, whichever modality it is", () => {
    // Production counts whether or not it was correct and whether or not it
    // was cued — only the weight changes.
    const out = playerSpokenPayloads(
      "es",
      "s1",
      "la maleta",
      [w("maleta")],
      visible,
      1_010_000,
    );
    expect(out).toHaveLength(1);
    expect(out[0].source).toBe("chat:echo:s1");
  });

  it("credits a conjugated surface through its lemma", () => {
    const out = playerSpokenPayloads(
      "es",
      "s1",
      "Ya facturé.",
      [w("facturé", "facturar")],
      [],
      0,
    );
    expect(out[0].source).toBe("chat:spoken:s1");
    // The SURFACE is named — the cloud lemmatizes; Level 1 stores surfaces.
    expect(out[0].onlySurfaces).toEqual(["facturé"]);
  });

  it("posts nothing for an empty utterance", () => {
    expect(playerSpokenPayloads("es", "s1", "", [], [], 0)).toEqual([]);
  });

  it("keeps a Japanese sentence whole from gloss to event", () => {
    // The gloss pass segments `昨日、学校へ行った。` server-side; what comes
    // back is the analyzer's own surfaces. Rejoining them with spaces is a
    // different sentence, which the analyzer read as 行う rather than 行く.
    const said = "昨日、学校へ行った。";
    const glossed = [
      w("昨日", "昨日"),
      w("学校", "学校"),
      w("へ"),
      w("行っ", "行く"),
      w("た"),
    ];
    const out = playerSpokenPayloads(
      "ja",
      "s1",
      said,
      glossed,
      [{ lemma: "学校", atMs: 1_000_000 }],
      1_010_000,
    );
    expect(out.map((p) => p.text)).toEqual([said, said]);
    const by = Object.fromEntries(out.map((p) => [p.source, p.onlySurfaces]));
    expect(by["chat:echo:s1"]).toEqual(["学校"]);
    expect(by["chat:spoken:s1"]).toContain("行っ");
    expect(by["chat:spoken:s1"]).not.toContain("学校");
  });
});

describe("echo window", () => {
  const visible = [{ lemma: "maleta", atMs: 1_000_000 }];

  it("counts a word still on screen as copied", () => {
    expect(productionModality("maleta", visible, 1_000_500)).toBe("echo");
  });

  it("counts a word from six beats ago as recalled", () => {
    // Not unbounded: a word met minutes ago is being recalled, not copied.
    expect(
      productionModality("maleta", visible, 1_000_000 + ECHO_WINDOW_MS + 1),
    ).toBe("spoken");
  });

  it("treats a revealed gloss as permanently cued for the scene", () => {
    const revealed = visibleLemmas([], {}, ["facturar"]);
    expect(productionModality("facturar", revealed, 9_999_999_999)).toBe(
      "echo",
    );
  });

  it("is case-insensitive", () => {
    expect(productionModality("Maleta", visible, 1_000_100)).toBe("echo");
  });

  it("does not treat the learner's OWN earlier words as cues", () => {
    // Repeating a word you produced last turn is still your word, not one the
    // app handed you.
    const transcript: TranscriptLine[] = [
      { id: "p1", speaker: PLAYER, say: "maleta", did: "", atMs: 1_000_000 },
      { id: "a1", speaker: "agent", say: "sí", did: "", atMs: 1_000_100 },
    ];
    const vis = visibleLemmas(transcript, {
      p1: [w("maleta")],
      a1: [w("sí")],
    });
    expect(vis.map((v) => v.lemma)).toEqual(["sí"]);
    expect(productionModality("maleta", vis, 1_000_200)).toBe("spoken");
  });

  it("splits a mixed utterance", () => {
    const split = splitProduction(
      [w("maleta"), w("perro")],
      visible,
      1_000_100,
    );
    expect(split.echo.map((x) => x.word)).toEqual(["maleta"]);
    expect(split.spoken.map((x) => x.word)).toEqual(["perro"]);
  });
});

describe("gloss taps", () => {
  it("names the tapped word as the focus, with no dwell claim", () => {
    // A tap has no measured dwell, and per savi-core's contract an absent
    // dwell keeps the pre-2026-08 treatment — so hover_lapse cannot fire on a
    // gesture nobody timed.
    const p = tapGlossPayload("es", "s1", line(), "maleta", 99_000);
    expect(p.source).toBe("chat:read:s1");
    expect(p.focusSurface).toBe("maleta");
    expect(p.focusContext).toBe("hover_glossed");
    expect(p.text).toBe("¿Tiene una maleta?");
    expect("hoverDwellMs" in p).toBe(false);
  });

  it("is stamped at the tap, and does not re-count the line", () => {
    // `line.atMs` put a tap on a resumed scene in the past; the line's other
    // words, sent again as Bare chat:read, were counted once per tap.
    const p = tapGlossPayload("es", "s1", line(), "maleta", 99_000);
    expect(p.occurredAtMs).toBe(99_000);
    expect(p.encounterContext).toBe("line_incidental");
  });

  it("records an unprompted label as passive restudy, not a retrieval", () => {
    const p = autoGlossPayload("es", "s1", line(), "maleta");
    expect(p.focusContext).toBe("glossed");
  });
});

describe("production the gloss could not split", () => {
  it("is recorded at the conservative weight rather than dropped", () => {
    const p = playerUnsplitPayload("es", "s1", "Quiero facturar", 5);
    expect(p?.source).toBe("chat:echo:s1");
    expect(p?.text).toBe("Quiero facturar");
    expect(playerUnsplitPayload("es", "s1", "  ", 5)).toBeNull();
  });
});
