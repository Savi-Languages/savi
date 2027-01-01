import { useState } from "react";
import type { LibraryEpisode } from "../lib/driveLibrary";
import { navigate } from "../lib/navigation";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import ScenePracticeSection from "./ScenePracticeSection";

export default function PracticeHome({
  episode,
  change,
}: {
  episode?: LibraryEpisode;
  change: (page: string) => void;
}) {
  const [settings, open] = useState(false);
  return (
    <>
      <button className="practice-hero" onClick={() => change("listen")}>
        <div className="practice-art" />
        <span>
          <small>Listen to a moment</small>
          <strong>{episode?.title || "Choose a recording"}</strong>
          {episode?.show}
          <Icon name="forward" size={20} />
        </span>
      </button>
      {(
        [
          [
            "discover",
            "cards",
            "Stay with this show",
            "Find the next episode or replay one you know.",
          ],
          [
            "search",
            "search",
            "How did they say it?",
            "Find a phrase in a recording.",
          ],
          [
            "speak",
            "speech",
            "Try a reply",
            "Ask for a situation and respond.",
          ],
        ] as const
      ).map(([tab, icon, title, note]) => (
        <button key={tab} className="practice-item" onClick={() => change(tab)}>
          <Icon name={icon} />
          <span>
            {title}
            <small>{note}</small>
          </span>
        </button>
      ))}
      <h2>Conversation</h2>
      <button className="practice-item" onClick={() => change("conversation")}>
        <Icon name="speech" />
        <span>
          Two-turn practice
          <small>Try a recent word aloud, even offline.</small>
        </span>
      </button>
      <div className="practice-conversation">
        <div className="practice-art town" />
        <h2>Situation practice</h2>
        <p>
          Choose a situation, speak or type a reply, and review the
          conversation.
        </p>
        <button
          className="practice-primary"
          onClick={() => navigate({ page: "review", section: "chat" })}
        >
          Try a scene
        </button>
      </div>
      <button
        className="practice-item"
        onClick={() => navigate({ page: "review", section: "scene-history" })}
      >
        <Icon name="clock" />
        <span>Earlier conversations</span>
      </button>
      <button className="practice-item" onClick={() => open(true)}>
        <Icon name="sliders" />
        <span>Scene preferences</span>
      </button>
      {settings && (
        <ReadingDialog
          page
          title="Scene preferences"
          onClose={() => open(false)}
        >
          <ScenePracticeSection />
        </ReadingDialog>
      )}
    </>
  );
}
