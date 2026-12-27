import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Studio } from "../../../packages/ui/src/views/Studio";
import type {
  Screen,
  ScreenData,
} from "../../../packages/ui/src/coast/studio/model";
import sample from "./coast-five.json";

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
    />
  );
}
createRoot(document.getElementById("root")!).render(<Preview />);
