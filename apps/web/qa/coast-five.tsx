import { PilotHome } from "./coast/PilotHome";
import homePilot from "./coast/PilotHome.css?inline";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Reader } from "@ui/coast/studio/Reader";
import { Glyph } from "@ui/coast/studio/Glyph";
import { Answer } from "@ui/views/studio/Answer";
import { Shows } from "@ui/views/studio/Shows";
import { Studio } from "../../../packages/ui/src/views/Studio";
import type {
  Screen,
  ScreenData,
} from "../../../packages/ui/src/coast/studio/model";
import sample from "./coast-five.json";
import pilotStyles from "./coast-pilot.css?inline";

// The signed-off Studio pilot used example illustrations, a Discover
// shortcut and a plain mnemonic. Keep those inputs out of live routes.
const pilot = new URLSearchParams(location.search).has("review");
const illustrated = pilot || new URLSearchParams(location.search).has("art");
function PilotMnemonic({ card }: Pick<ScreenData, "card">) {
  return (
    <section className="reviewKanji">
      <style>{pilotStyles}</style>
      <h3>Kanji</h3>
      <div className="kanjiMeaning">
        <span lang="ja" className="kanjiTile">
          {card.term}
        </span>
        <div className="onKun">
          <span>
            <small>On’yomi</small>
            <span lang="ja">{card.on}</span>
          </span>
          <span>
            <small>Kun’yomi</small>
            <span lang="ja">{card.kun}</span>
          </span>
        </div>
      </div>
      <p className="hint kanjiTip">
        <span lang="ja">{card.hint}</span>
      </p>
    </section>
  );
}

const pages: Screen[] = ["home", "shows", "reader", "answer", "stats"];
function Preview() {
  const [page, set] = useState<Screen>(
    pages.find((x) => location.hash === "#" + x) ?? "home",
  );
  const [query, search] = useState("");
  const [day, select] = useState(6);
  const [seconds, seek] = useState(sample.seconds);
  const [period, choose] = useState(7);
  const data: ScreenData = {
    ...(sample as ScreenData),
    resume: {
      ...sample.resume,
      cover: illustrated ? <Glyph name="Harbor" /> : undefined,
    },
    next: sample.next.map((entry, i) => ({
      ...entry,
      cover: illustrated ? (
        <Glyph name={i === 0 ? "Train" : "Market"} />
      ) : undefined,
    })),
    day,
    seconds,
    elapsed: "00:" + String(Math.floor(seconds)).padStart(2, "0"),
    shows: (sample as ScreenData).shows.filter((s) => s.name.includes(query)),
  };
  function command(action: string) {
    const [key, arg] = action.split(":");
    if (key === "day") {
      select(Number(arg));
      return;
    }
    if (key === "clear") {
      search("");
      const input = document
        .querySelector(".coast-studio")
        ?.shadowRoot?.querySelector("input");
      if (input) input.value = "";
      return;
    }
    if (key === "clip") {
      const u = new SpeechSynthesisUtterance(data.card.term);
      u.lang = "ja-JP";
      speechSynthesis.speak(u);
      return;
    }
    if (key === "look") {
      const u = new SpeechSynthesisUtterance(arg);
      u.lang = "ja-JP";
      speechSynthesis.speak(u);
      return;
    }
    const next: Record<string, Screen> = {
      "root:home": "home",
      "root:shows": "shows",
      "root:review": "answer",
      "go:review": "answer",
      "root:stats": "stats",
      "resumeEpisode:0": "reader",
      "selectSeries:0": "reader",
      "back:books": "home",
      leaveReview: "home",
      "rate:1": "home",
      "rate:3": "home",
    };
    if (next[action]) {
      search("");
      set(next[action]);
      return;
    }
    window.parent.postMessage({ type: "soak-preview", action }, "*");
  }
  return (
    <Studio
      key={page}
      frame
      theme={
        new URLSearchParams(location.search).has("night") ? "dark" : "light"
      }
      page={page}
      data={data}
      onCommand={command}
      onSearch={search}
      onSeek={seek}
      onPeriod={(value) => {
        choose(value);
        if (period !== value) command("period:" + value);
      }}
    >
      {pilot && page === "home" ? (
        <>
          <style>{homePilot}</style>
          <PilotHome data={data} />
        </>
      ) : pilot && page === "answer" ? (
        <Answer data={data} extra={<PilotMnemonic card={data.card} />} />
      ) : pilot && page === "reader" ? (
        <>
          <style>{pilotStyles}</style>
          <Reader data={data} />
        </>
      ) : pilot && page === "shows" ? (
        <Shows
          pilot
          data={data}
          tools={
            <>
              <style>{pilotStyles}</style>
              <button
                type="button"
                className="ib soft"
                data-command="go:media"
                aria-label="Discover shows, movies and podcasts"
              >
                <Glyph name="Discover" />
              </button>
            </>
          }
        />
      ) : undefined}
    </Studio>
  );
}
createRoot(document.getElementById("root")!).render(<Preview />);
