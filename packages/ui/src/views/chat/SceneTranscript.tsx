// The scene itself: a transcript of beats, each word tappable.
//
// One deliberate absence: there is no "correct/incorrect" marking — feedback
// during a scene is the character's reaction, and the debrief comes after.
//
// Stage directions render on the side of the line they happened on, which is
// `didFirst`'s whole reason to exist: "looks at the schedule" printed under a
// quoted departure time reads as an afterthought rather than as the checking
// that produced the answer. Scroll-following lives in `chat/autoscroll.ts`,
// and follows only a reader who is already at the bottom.

import { heardByPlayer } from "../../lib/chat/types";
import { useState } from "react";
import {
  autoGlossed,
  glossFor,
  speakerName,
  tokenize,
  toneOf,
} from "./chatPresentation";
import { SpeakerIcon } from "./icons";
import type { GlossWord } from "../../lib/types";
import type { SceneState, TranscriptLine } from "../../lib/chat/types";

interface Props {
  scene: SceneState;
  beats: TranscriptLine[];
  glossed: Record<string, GlossWord[]>;
  /** Hide NPC speech until asked — the audio-only difficulty mode. */
  hideSpeech: boolean;
  autoGloss: boolean;
  onReplay(line: TranscriptLine): void;
  /** Label one tapped word. Resolves `null` when none could be got. */
  onReveal(line: TranscriptLine, word: string): Promise<string | null>;
}

export default function SceneTranscript({
  scene,
  beats,
  glossed,
  hideSpeech,
  autoGloss,
  onReplay,
  onReveal,
}: Props) {
  return (
    <ol className="flex flex-col gap-3">
      {/* Only what the learner witnessed. A line the orchestrator wrote to one
          character about their time away is theirs, not the learner's. */}
      {beats.filter(heardByPlayer).map((line) => (
        <Beat
          key={line.id}
          scene={scene}
          line={line}
          words={glossed[line.id]}
          hideSpeech={hideSpeech}
          autoGloss={autoGloss}
          onReplay={onReplay}
          onReveal={onReveal}
        />
      ))}
    </ol>
  );
}

function Beat({
  scene,
  line,
  words,
  hideSpeech,
  autoGloss,
  onReplay,
  onReveal,
}: {
  scene: SceneState;
  line: TranscriptLine;
  words: GlossWord[] | undefined;
  hideSpeech: boolean;
  autoGloss: boolean;
  onReplay(line: TranscriptLine): void;
  onReveal(line: TranscriptLine, word: string): Promise<string | null>;
}) {
  const tone = toneOf(line);
  const name = speakerName(scene, line);
  // Per-line, not global: revealing one line's text should not undo the mode
  // for the rest of the scene.
  const [revealed, setRevealed] = useState(false);
  const hidden = hideSpeech && tone === "speech" && !revealed;

  if (tone === "narration") {
    return (
      <li className="px-1 text-sm italic text-muted">{line.did || line.say}</li>
    );
  }

  if (tone === "player") {
    // Said and done in the same beat is one act, so it renders as one turn —
    // the bubble plus what accompanied it, not two entries. `didFirst` puts
    // them in the order the learner typed them: an action added under a line
    // reads below it, an action the line was added TO reads above.
    const accompanying =
      line.say !== "" && line.did !== "" ? (
        <p className="px-1 text-sm italic text-muted">{line.did}</p>
      ) : null;
    return (
      <li className="scene-player flex flex-col items-end gap-0.5">
        {line.didFirst && accompanying}
        <span
          className={
            "max-w-[85%] rounded-card rounded-br-sm bg-accent-dim px-3 py-2 " +
            "text-[15px] text-text"
          }
        >
          {line.say || <span className="italic text-muted">{line.did}</span>}
        </span>
        {!line.didFirst && accompanying}
      </li>
    );
  }

  const stageDirection =
    line.did !== "" ? (
      <p className="px-1 text-sm italic text-muted">{line.did}</p>
    ) : null;

  return (
    <li className="scene-other flex flex-col gap-1">
      <div className="flex items-baseline gap-2">
        <span
          className={"text-xs font-medium uppercase tracking-wide text-muted"}
        >
          {name}
        </span>
        <button
          type="button"
          onClick={() => onReplay(line)}
          aria-label={`Play ${name}'s line again`}
          className="text-muted transition-colors hover:text-accent"
        >
          <SpeakerIcon size={15} />
        </button>
      </div>

      {line.didFirst && stageDirection}
      {hidden ? (
        <button
          type="button"
          onClick={() => setRevealed(true)}
          className={
            "self-start rounded-card border border-dashed border-border px-3 " +
            "py-2 text-sm text-muted transition-colors hover:border-accent " +
            "hover:text-accent"
          }
        >
          Show what they said
        </button>
      ) : (
        <p
          className={
            "max-w-[85%] rounded-card rounded-bl-sm bg-surface px-3 py-2 " +
            "text-[15px] leading-relaxed text-text"
          }
        >
          {tokenize(line.say, scene.lang, words).map((token, i) =>
            token.word ? (
              <Word
                key={i}
                surface={token.text}
                info={glossFor(words, token.text)}
                autoGloss={autoGloss}
                onReveal={() => onReveal(line, token.text)}
              />
            ) : (
              <span key={i}>{token.text}</span>
            ),
          )}
        </p>
      )}
      {!line.didFirst && stageDirection}
    </li>
  );
}

function Word({
  surface,
  info,
  autoGloss,
  onReveal,
}: {
  surface: string;
  info: GlossWord | undefined;
  autoGloss: boolean;
  onReveal(): Promise<string | null>;
}) {
  // EVERY word is tappable, including the ones the gloss pass skipped as
  // already known. That skip is a belief about the learner, and the tap is
  // the learner saying otherwise — so a word with no stored label is looked
  // up on demand rather than rendered as dead text.
  const [fetched, setFetched] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "shown" | "empty">(
    "idle",
  );
  const label = fetched ?? info?.gloss;
  const visible = state === "shown" || autoGlossed(info, autoGloss);

  return (
    <button
      type="button"
      onClick={() => {
        if (state === "shown" || state === "loading") return;
        setState("loading");
        void onReveal().then((got) => {
          if (got) setFetched(got);
          setState(got || info?.gloss ? "shown" : "empty");
        });
      }}
      className={
        "relative cursor-help rounded-sm px-0.5 transition-colors " +
        "hover:bg-surface-2"
      }
    >
      {visible && label ? (
        <ruby>
          {surface}
          <rt className="text-[10px] text-accent">{label}</rt>
        </ruby>
      ) : state === "loading" ? (
        <ruby>
          {surface}
          <rt className="text-[10px] text-muted">…</rt>
        </ruby>
      ) : (
        surface
      )}
    </button>
  );
}
