import { useState, type ReactNode } from "react";
import type { CardDisplay } from "../lib/reviewCard";
import ReadingDialog from "./ReadingDialog";
import CardPreferences from "./CardPreferences";
import Icon from "./Icon";
import { QuestionPanel, useQuestionThread } from "./ReaderQuestions";
import { useStudyAccountRevision } from "../lib/studyAccountRevision";
import { splitAroundSurface } from "../lib/encounterLine";

export default function ReviewDetailsSheet(
  props: Parameters<typeof Details>[0],
) {
  const owner = useStudyAccountRevision();
  const key = JSON.stringify([
    owner,
    props.lang,
    props.source,
    props.sentence,
    props.word,
    props.context,
    props.surface,
    props.offset,
  ]);
  return <Details key={key} {...props} />;
}

function Details({
  open,
  display,
  onDisplayChange,
  close,
  episode = false,
  lang,
  word,
  surface,
  offset,
  reading,
  sentence,
  context,
  source,
  meaning,
  children,
}: {
  open: boolean;
  display: CardDisplay;
  onDisplayChange?: (value: CardDisplay) => void;
  close: () => void;
  episode?: boolean;
  lang: string;
  word: string;
  surface?: string;
  offset?: number;
  reading?: string;
  sentence: string;
  context?: string;
  source: string;
  meaning: string;
  children: ReactNode;
}) {
  const [options, showOptions] = useState(false);
  // A reply can arrive after both dialogs close. Keep the thread on the card.
  const conversation = useQuestionThread();
  if (!open) return null;
  const match = splitAroundSurface(sentence, surface || word, offset);
  const selected = match?.[1] || word;
  return (
    <ReadingDialog
      sheet
      title="Card details"
      tools={
        onDisplayChange && (
          <button
            type="button"
            aria-label="Card display settings"
            aria-haspopup="dialog"
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              showOptions(true);
            }}
          >
            <Icon name="sliders" size={20} />
          </button>
        )
      }
      onClose={close}
      footer={
        sentence.trim() ? (
          <div className="episode-card-question">
            <QuestionPanel
              conversation={conversation}
              primary
              episode={source}
              reading={selected === word ? reading : undefined}
              input={{
                lang,
                sentence,
                context: context || sentence,
                selected,
                offset: match?.[0].length,
                ...(selected !== word ? { headword: word } : {}),
              }}
              notes={meaning}
            />
          </div>
        ) : (
          <p>Sentence unavailable. You can still review this word.</p>
        )
      }
    >
      {options && onDisplayChange && (
        <CardPreferences
          episode={episode}
          title="Card display settings"
          value={display}
          onChange={onDisplayChange}
          close={() => showOptions(false)}
        />
      )}
      {children}
    </ReadingDialog>
  );
}
