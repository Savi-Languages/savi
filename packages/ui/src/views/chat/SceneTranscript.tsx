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

import { useState } from "react";
import { autoGlossed, glossFor, speakerName, tokenize, toneOf } from "./chatPresentation";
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
  onReveal(line: TranscriptLine, word: string, gloss: string): void;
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
      {beats.map((line) => (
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
  onReveal(line: TranscriptLine, word: string, gloss: string): void;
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
    // the bubble plus what accompanied it, not two entries.
    return (
      <li className="flex flex-col items-end gap-0.5">
        <span className="max-w-[85%] rounded-card rounded-br-sm bg-accent-dim px-3 py-2 text-[15px] text-text">
          {line.say || <span className="italic text-muted">{line.did}</span>}
        </span>
        {line.say !== "" && line.did !== "" && (
          <p className="px-1 text-sm italic text-muted">{line.did}</p>
        )}
      </li>
    );
  }

  const stageDirection =
    line.did !== "" ? <p className="px-1 text-sm italic text-muted">{line.did}</p> : null;

  return (
    <li className="flex flex-col gap-1">
      <div className="flex items-baseline gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-muted">{name}</span>
        <button
          type="button"
          onClick={() => onReplay(line)}
          aria-label={`Play ${name}'s line again`}
          className="text-xs text-muted transition-colors hover:text-accent"
        >
          🔊
        </button>
      </div>
      
      {line.didFirst && stageDirection}
      {hidden ? (
        <button
          type="button"
          onClick={() => setRevealed(true)}
          className="self-start rounded-card border border-dashed border-border px-3 py-2 text-sm text-muted transition-colors hover:border-accent hover:text-accent"
        >
          Show what they said
        </button>
      ) : (
        <p className="max-w-[85%] rounded-card rounded-bl-sm bg-surface px-3 py-2 text-[15px] leading-relaxed text-text">
          {tokenize(line.say).map((token, i) =>
            token.word ? (
              <Word
                key={i}
                surface={token.text}
                info={glossFor(words, token.text)}
                autoGloss={autoGloss}
                onReveal={(gloss) => onReveal(line, token.text, gloss)}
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
  onReveal(gloss: string): void;
}) {
  const [shown, setShown] = useState(false);
  const label = info?.gloss;
  const visible = shown || autoGlossed(info, autoGloss);

  // A word with no label to give is plain text, not a dead button — offering a
  // tap that does nothing is worse than not offering one.
  if (!label) return <span>{surface}</span>;

  return (
    <button
      type="button"
      onClick={() => {
        if (!shown) {
          setShown(true);
          onReveal(label);
        }
      }}
      className="relative cursor-help rounded-sm px-0.5 transition-colors hover:bg-surface-2"
    >
      {visible ? (
        <ruby>
          {surface}
          <rt className="text-[10px] text-accent">{label}</rt>
        </ruby>
      ) : (
        surface
      )}
    </button>
  );
}
