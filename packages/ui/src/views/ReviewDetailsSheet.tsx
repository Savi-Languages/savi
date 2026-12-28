import { useState, type ReactNode } from "react";
import type { CardDisplay } from "../lib/reviewCard";
import ReadingDialog from "./ReadingDialog";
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
              context: context || sentence,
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
      {children}
    </ReadingDialog>
  );
}
