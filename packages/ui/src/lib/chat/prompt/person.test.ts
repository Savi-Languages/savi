import { describe, expect, it } from "vitest";
import {
  mentionsThePlayer,
  toCharacterPerspective,
  toSecondPerson,
} from "./person";

describe("toSecondPerson", () => {
  it("rewrites the sentence that prompted this", () => {
    // Verbatim from a real scene header.
    expect(
      toSecondPerson(
        "The player needs to sign up for a training course and get a clear " +
          "understanding of the process.",
      ),
    ).toBe(
      "You need to sign up for a training course and get a clear " +
        "understanding of the process.",
    );
  });

  it("fixes agreement, which is the half a substitution gets wrong", () => {
    // "You needs" is worse than what it replaced.
    expect(toSecondPerson("The player has a ticket.")).toBe(
      "You have a ticket.",
    );
    expect(toSecondPerson("The player is at the counter.")).toBe(
      "You are at the counter.",
    );
    expect(toSecondPerson("The player wants a refund.")).toBe(
      "You want a refund.",
    );
    expect(toSecondPerson("The player doesn't know the price.")).toBe(
      "You don't know the price.",
    );
  });

  it("leaves a modal alone — it never agreed in the first place", () => {
    expect(toSecondPerson("The player must complete the paperwork.")).toBe(
      "You must complete the paperwork.",
    );
    expect(toSecondPerson("The player should ask for a receipt.")).toBe(
      "You should ask for a receipt.",
    );
  });

  it("keeps the capital where the sentence had one", () => {
    expect(toSecondPerson("Then the player pays.")).toBe("Then you pay.");
    expect(toSecondPerson("The player pays.")).toBe("You pay.");
  });

  it("handles the learner as an object, not only as a subject", () => {
    expect(toSecondPerson("She hands the player a form.")).toBe(
      "She hands you a form.",
    );
  });

  it("only touches the word immediately after", () => {
    // A verb further along agrees with something else; reaching for it would
    // start rewriting sentences rather than fixing one.
    expect(
      toSecondPerson("The player waits while the clerk checks the screen."),
    ).toBe("You wait while the clerk checks the screen.");
  });

  it("does not de-inflect a word that is not a verb", () => {
    expect(toSecondPerson("The player always arrives late.")).toBe(
      "You always arrives late.",
    );
    expect(toSecondPerson("The player pass the desk.")).toBe(
      "You pass the desk.",
    );
  });

  it("leaves text that never mentioned the player untouched", () => {
    const clean = "You are at the community centre. The receptionist looks up.";
    expect(toSecondPerson(clean)).toBe(clean);
    expect(mentionsThePlayer(clean)).toBe(false);
  });

  it("does not rewrite an unrelated 'player'", () => {
    // A CD player is not the learner.
    const s = "A music player sits on the counter.";
    expect(toSecondPerson(s)).toBe(s);
  });

  it("never touches a 'you' that was already there", () => {
    // The agreement fix applies ONLY to the verb attached to the subject it
    // just replaced. Run over the whole string it would de-inflect words in
    // sentences it had no business editing.
    const s = "You press the bell. The clerk looks up and the player waits.";
    expect(toSecondPerson(s)).toBe(
      "You press the bell. The clerk looks up and you wait.",
    );
  });

  it("is idempotent", () => {
    const once = toSecondPerson("The player needs a card.");
    expect(toSecondPerson(once)).toBe(once);
  });

  it("detects what it rewrites", () => {
    expect(mentionsThePlayer("The player waits.")).toBe(true);
    expect(mentionsThePlayer("the player waits.")).toBe(true);
    expect(mentionsThePlayer("You wait.")).toBe(false);
  });
});

describe("toCharacterPerspective", () => {
  // The log every character reads is written to the LEARNER. Turned around,
  // or a model told "you are Martín" reads a log where Martín is "he" and
  // "you" is somebody else — and answers as somebody else.
  it("turns the player's 'you' into 'the player'", () => {
    expect(toCharacterPerspective("turns to face you", "Rosa")).toBe(
      "turns to face the player",
    );
    expect(toCharacterPerspective("gripping your wrist", "Rosa")).toBe(
      "gripping the player's wrist",
    );
    expect(toCharacterPerspective("You open the door", "Rosa")).toBe(
      "The player open the door",
    );
  });

  it("turns the reader's own name into 'you', with agreement", () => {
    expect(
      toCharacterPerspective("Martín turns his face to the wall", "Martín"),
    ).toBe("You turn his face to the wall");
    expect(toCharacterPerspective("Martín's shoulder tenses", "Martín")).toBe(
      "Your shoulder tenses",
    );
    expect(toCharacterPerspective("nods at Martín", "Martín")).toBe(
      "nods at you",
    );
  });

  it("does both, in the order that keeps them apart", () => {
    // The line that produced the slip. "you" here is the player; Martín is
    // the reader. Run the other way round, the new "you" would become "the
    // player" and the reader would vanish from their own log.
    expect(
      toCharacterPerspective(
        "Martín sits up slightly, eyes wide, gripping your wrist",
        "Martín",
      ),
    ).toBe("You sit up slightly, eyes wide, gripping the player's wrist");
    expect(
      toCharacterPerspective(
        "Rosa nods and moves toward Martín, but he sits up",
        "Martín",
      ),
    ).toBe("Rosa nods and moves toward you, but he sits up");
  });

  it(
    "leaves other people's names and a " + "name inside a longer word alone",
    () => {
      expect(
        toCharacterPerspective("Rosa takes the thermometer", "Martín"),
      ).toBe("Rosa takes the thermometer");
      expect(toCharacterPerspective("Mariana waves", "Ana")).toBe(
        "Mariana waves",
      );
    },
  );

  it("capitalises at the start of a sentence", () => {
    expect(
      toCharacterPerspective("She nods. Martín looks away.", "Martín"),
    ).toBe("She nods. You look away.");
  });
});
