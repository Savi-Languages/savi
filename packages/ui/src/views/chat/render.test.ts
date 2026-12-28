// Render smoke tests for the scene views.
//
// `packages/ui` vitest is node-env and only collects `*.test.ts`, so a `.tsx`
// component is never otherwise exercised — the pure logic is tested to death
// and the views are not tested at all. These server-render each view with
// realistic props and assert the things a screenshot would: that the character
// is named, that the target-language line and its gloss are on screen, that
// the disclosure actually says what it promises to say.
//
// `renderToString` rather than jsdom: effects do not run, which is the point —
// this checks the RENDER path, where a crash takes the whole page down, and
// needs no DOM environment to do it. React is imported via createElement so
// the file can stay `.ts` and be collected.

import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { GlossWord } from "../../lib/types";
import type { SceneState, TranscriptLine } from "../../lib/chat/types";
import ChatDisclosure from "./ChatDisclosure";
import SceneTranscript from "./SceneTranscript";

const scene = {
  id: "s1",
  lang: "es",
  brief: {
    title: "Check-in",
    setting: "A counter.",
    goal: "Check the bag.",
    opening: "You reach the counter.",
    cast: [
      {
        id: "agent",
        name: "Lucía",
        role: "agent",
        voice: "brisk",
        knows: "k",
        wants: "w",
      },
    ],
    beats: [],
    targets: ["maleta"],
  },
  cast: { personas: {}, channels: {} },
  transcript: [],
  coverage: { planned: ["maleta"], surfaced: {} },
  turn: 1,
  outcome: null,
  startedAtMs: 0,
} as unknown as SceneState;

const beats: TranscriptLine[] = [
  {
    id: "n1",
    speaker: "narrator",
    say: "",
    did: "You reach the counter.",
    atMs: 0,
  },
  {
    id: "a1",
    speaker: "agent",
    say: "¿Tiene una maleta?",
    did: "she looks up",
    atMs: 1,
  },
  {
    id: "p1",
    speaker: "player",
    say: "Sí, una maleta grande",
    did: "",
    atMs: 2,
  },
];

/** Render an arbitrary set of beats through the same component. */
function render(lines: TranscriptLine[]): string {
  return text(
    renderToString(
      h(SceneTranscript, {
        scene,
        beats: lines,
        glossed,
        hideSpeech: false,
        autoGloss: false,
        onReplay: () => {},
        onReveal: async () => null,
      }),
    ),
  );
}

const glossed: Record<string, GlossWord[]> = {
  a1: [{ word: "maleta", lemma: "maleta", gloss: "suitcase" }],
};

/** The text a reader would see. Each line is rendered as one element per word
 *  so any of them can be tapped, so the raw HTML never contains a contiguous
 *  sentence — which is exactly what a reader does see. */
function text(html: string): string {
  return html.replace(/<[^>]*>/g, "");
}

function transcript(
  over: { hideSpeech?: boolean; autoGloss?: boolean } = {},
): string {
  return renderToString(
    h(SceneTranscript, {
      scene,
      beats,
      glossed,
      hideSpeech: over.hideSpeech ?? false,
      autoGloss: over.autoGloss ?? false,
      onReplay: () => {},
      onReveal: async () => null,
    }),
  );
}

describe("SceneTranscript", () => {
  it("renders each kind of beat", () => {
    const seen = text(transcript());
    expect(seen).toContain("Lucía");
    expect(seen).toContain("¿Tiene una maleta?");
    expect(seen).toContain("You reach the counter.");
    expect(seen).toContain("Sí, una maleta grande");
    // The stage direction rides with its line.
    expect(seen).toContain("she looks up");
  });

  it("reproduces the line exactly, despite rendering it word by word", () => {
    // Every word is its own element so it can be tapped; a reconstruction that
    // dropped the ¿ or the ? would read as a typo in the target language.
    expect(text(transcript())).toContain("¿Tiene una maleta?");
  });

  it("hides speech in audio-only mode, and offers to show it", () => {
    const html = transcript({ hideSpeech: true });
    const seen = text(html);
    expect(seen).not.toContain("¿Tiene una maleta?");
    expect(seen).toContain("Show what they said");
    // The learner's own words are never hidden — they wrote them.
    expect(seen).toContain("Sí, una maleta grande");
    // Narration is not speech practice, so it stays visible.
    expect(seen).toContain("You reach the counter.");
  });

  it("shows a label unprompted only when auto-gloss is on", () => {
    expect(text(transcript({ autoGloss: false }))).not.toContain("suitcase");
    expect(text(transcript({ autoGloss: true }))).toContain("suitcase");
  });

  it("renders an auto-gloss as ruby, so the line still reads as a line", () => {
    expect(transcript({ autoGloss: true })).toContain("<ruby>");
  });

  it("puts a stage direction on the side of the line it happened on", () => {
    const line = {
      speaker: "agent",
      say: "El próximo tren es a las 12:30.",
      atMs: 1,
    };
    const after = render([{ ...line, id: "x1", did: "looks at the schedule" }]);
    const before = render([
      { ...line, id: "x2", did: "looks at the schedule", didFirst: true },
    ]);

    // Present in BOTH, first: `indexOf` returns -1 for a direction that never
    // rendered at all, and -1 satisfies "comes first" without being on screen.
    for (const seen of [after, before]) {
      expect(seen).toContain("looks at the schedule");
      expect(seen).toContain("12:30");
    }
    // Order is meaning here: checking the schedule and THEN quoting a time is
    // a different beat from quoting a time and then checking.
    expect(after.indexOf("looks at the schedule")).toBeGreaterThan(
      after.indexOf("12:30"),
    );
    expect(before.indexOf("looks at the schedule")).toBeLessThan(
      before.indexOf("12:30"),
    );
  });

  it("renders a said-and-done turn as one turn", () => {
    // The learner waved AND spoke in the same beat; two entries would read as
    // two turns, which is the thing the composer exists to avoid.
    const seen = render([
      {
        id: "p2",
        speaker: "player",
        say: "Disculpe",
        did: "I wave at the clerk",
        atMs: 3,
      },
    ]);
    expect(seen).toContain("Disculpe");
    expect(seen).toContain("I wave at the clerk");
  });

  it("offers a tap on EVERY word, not only the labelled ones", () => {
    // The gloss pass skips words it believes the learner knows. That is a
    // belief; the tap is the learner saying otherwise, and a word rendered as
    // dead text cannot say it.
    const html = renderToString(
      h(SceneTranscript, {
        scene,
        beats: [
          { id: "a2", speaker: "agent", say: "Hola maleta", did: "", atMs: 1 },
        ],
        // Only one of the two words has a stored label.
        glossed: {
          a2: [{ word: "maleta", lemma: "maleta", gloss: "suitcase" }],
        },
        hideSpeech: false,
        autoGloss: false,
        onReplay: () => {},
        onReveal: async () => null,
      }),
    );
    expect(html.match(/<button/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(text(html)).toContain("Hola");
  });

  it("draws the replay control as an icon, not an emoji", () => {
    // Emoji were the only ones in the product's chrome, and the glyph comes
    // from the OS — a different weight and colour on each of the three
    // webviews we ship on.
    const html = transcript();
    expect(html).toContain("<svg");
    expect(html).not.toMatch(/🔊|🎤/u);
  });

  it("survives a line it has no gloss data for", () => {
    // The gloss call is allowed to fail; a scene must not go down with it.
    const html = renderToString(
      h(SceneTranscript, {
        scene,
        beats,
        glossed: {},
        hideSpeech: false,
        autoGloss: true,
        onReplay: () => {},
        onReveal: async () => null,
      }),
    );
    expect(text(html)).toContain("¿Tiene una maleta?");
  });
});

describe("ChatDisclosure", () => {
  const raw = renderToString(
    h(ChatDisclosure, { onAccepted: () => {}, onBack: () => {} }),
  );
  const html = text(raw);

  it("says what is stored and where", () => {
    expect(html).toContain("stored in your Soak account");
    expect(html).toMatch(/delete/i);
  });

  it("says that speaking sends audio to a third party", () => {
    // Reassurance-by-omission is the trap here: naming the second party is the
    // whole reason this screen exists.
    expect(html).toContain("speech-to-text provider");
    expect(html).toMatch(/keeps only the text/i);
    expect(html).toContain("You can type any turn");
  });

  it("names the providers and does not promise what they do not", () => {
    // It promised the audio was discarded the moment the text came back.
    // Retention is per provider AND per endpoint: Groq's audio endpoints may
    // keep inputs up to 30 days; OpenAI's transcription endpoint keeps none
    // for abuse monitoring, so the general-API 30-day example misled.
    expect(html).toContain("Groq");
    expect(html).toContain("OpenAI");
    expect(html).toContain("Your own provider key takes priority");
    expect(html).toContain("zero data retention");
    expect(html).toMatch(/no abuse-monitoring retention/i);
    expect(html).toMatch(
      /Groq may keep transcription audio for up to\s+30 days/,
    );
    expect(html).not.toMatch(/OpenAI[^.]*30 days/);
    expect(html).toMatch(/depend on the\s+account/);
    expect(html).not.toMatch(/discarded as soon as/i);
  });

  it("reaffirms that ambient capture is unchanged", () => {
    expect(html).toMatch(/transcribed on this device/i);
    expect(html).toMatch(/never leaves it/i);
  });

  it("offers a way forward", () => {
    // Structure, not copy. The wording here is product voice and gets edited;
    // pinning the exact sentence just makes an honest copy change look like a
    // regression. What must not change is that there IS an accept control.
    expect(raw).toContain("<button");
    expect(html).toMatch(/only see this once/i);
  });
});
