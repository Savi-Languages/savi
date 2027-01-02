import { useState, type ReactNode } from "react";
import type { CardDisplay } from "../lib/reviewCard";
import ReadingDialog from "./ReadingDialog";
import "../coast/study-details.css";
import CardPreferences from "./CardPreferences";
import Icon from "./Icon";
import { QuestionPanel, useQuestionThread } from "./ReaderQuestions";

export default function ReviewDetailsSheet({
  open,
  display,
  onDisplayChange,
  close,
  episode = false,
  lang,
  word,
  reading,
  sentence,
  source,
  meaning,
  pronunciation,
  children,
}: {
  open: boolean;
  display: CardDisplay;
  onDisplayChange?: (value: CardDisplay) => void;
  close: () => void;
  episode?: boolean;
  lang: string;
  word: string;
  reading?: string;
  sentence: string;
  source: string;
  meaning: string;
  pronunciation?: ReactNode;
  children: ReactNode;
}) {
  const [options, showOptions] = useState(false);
  // A reply can arrive after both dialogs close. Keep the thread on the card.
  const conversation = useQuestionThread();
  if (!open) return null;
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
            onClick={() => showOptions(true)}
          >
            <Icon name="sliders" size={20} />
          </button>
        )
      }
      onClose={close}
      footer={
        <div className="episode-card-question">
          <QuestionPanel
            conversation={conversation}
            primary
            episode={source}
            reading={reading}
            input={{
              lang,
              sentence,
              context: sentence,
              selected: word,
            }}
            notes={meaning}
          />
        </div>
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
      {episode ? (
        <div className="study-notes">
          {word && (
            <div className="study-headword">
              <h3 lang={lang}>{word}</h3>
              {display.reading && reading && reading !== word && (
                <span lang={lang}>{reading}</span>
              )}
              {pronunciation}
            </div>
          )}
          {children}
        </div>
      ) : (
        children
      )}
    </ReadingDialog>
  );
}
