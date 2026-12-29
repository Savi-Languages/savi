import type { ReactNode } from "react";
import { useState, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Home } from "./studio/Home";
import { StudioCommand } from "./studio/commands";
import { Shows } from "./studio/Shows";
import { Reader } from "../coast/studio/Reader";
import { Answer } from "./studio/Answer";
import { TimeStats } from "./studio/TimeStats";
import { Glyph } from "../coast/studio/Glyph";
import type { Screen, ScreenData } from "../coast/studio/model";
import palette from "../coast/tokens.css?inline";
import styles from "../coast/studio/screen.css?inline";
import kanjiStyles from "../coast/kanji.css?inline";
import "../coast/studio/fonts.css";

const pages = {
  home: Home,
  shows: Shows,
  reader: Reader,
  answer: Answer,
  stats: TimeStats,
};
const tabs = [
  ["home", "Home", "Home"],
  ["shows", "Library", "Library"],
  ["review", "Review", "Review"],
  ["stats", "Stats", "Stats"],
  ["more", "More", "More"],
] as const;
interface Props {
  page: Screen;
  data?: ScreenData;
  children?: ReactNode;
  content?: ReactNode;
  theme?: "light" | "dark";
  onCommand: (command: string) => void;
  onSearch?: (value: string) => void;
  onSeek?: (seconds: number) => void;
  onPeriod?: (period: number) => void;
  frame?: boolean;
}
export function Studio({
  page,
  data,
  onCommand,
  onSearch,
  onSeek,
  onPeriod,
  children,
  content,
  theme = "light",
  frame = false,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  const [root, setRoot] = useState<ShadowRoot>();
  useLayoutEffect(() => {
    const host = ref.current!;
    setRoot(host.shadowRoot ?? host.attachShadow({ mode: "open" }));
  }, []);
  useLayoutEffect(() => {
    if (frame || typeof ResizeObserver === "undefined") return;
    const el = ref.current!;
    const resize = () => setWide(el.clientWidth >= 880);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [frame]);
  const View = pages[page];
  const normal = page !== "answer" && page !== "reader";
  return (
    <div className="coast-studio" ref={ref}>
      {content}
      {root &&
        createPortal(
          <>
            <style>
              {palette + styles + (page === "answer" ? kanjiStyles : "")}
            </style>
            <section
              id="device"
              data-coast-studio=""
              data-dev={wide ? "desktop" : "android"}
              data-theme={theme}
              data-coast={page === "answer" ? theme : undefined}
              data-id={page}
              className={frame ? "still framed" : "still"}
              aria-label="Soak"
              onClickCapture={(event) => {
                const action = (event.target as Element).closest<HTMLElement>(
                  "[data-command]",
                )?.dataset.command;
                if (action) onCommand(action);
              }}
              onInput={(event) => {
                const el = event.target as HTMLInputElement;
                if (el.type === "search") onSearch?.(el.value);
                if (el.type === "range") onSeek?.(el.valueAsNumber);
              }}
              onChange={(event) => {
                if (event.target instanceof HTMLSelectElement)
                  onPeriod?.(Number(event.target.value));
              }}
            >
              <div id="glass" key={page}>
                <div
                  className={
                    normal
                      ? "surface normal"
                      : page === "reader"
                        ? "surface full readerSurface"
                        : "surface full"
                  }
                  data-screen={page}
                  tabIndex={-1}
                >
                  {frame && (
                    <div className="os" aria-hidden="true">
                      <strong>9:41</strong>
                      <i className="lens"></i>
                      <span>
                        <Glyph name="Wifi" />
                        <Glyph name="Signal" />
                        <i className="battery"></i>
                      </span>
                    </div>
                  )}
                  <div className="shell">
                    <div className="workarea">
                      <StudioCommand.Provider value={onCommand}>
                        {children ?? (data && <View data={data} />)}
                      </StudioCommand.Provider>
                      {normal && frame && (
                        <nav className="tabs" aria-label="Main">
                          {tabs.map(([key, label, icon]) => (
                            <button
                              type="button"
                              key={key}
                              className={page === key ? "current" : undefined}
                              data-command={"root:" + key}
                              aria-current={page === key ? "page" : undefined}
                            >
                              <span>
                                <Glyph name={icon} />
                              </span>
                              {label}
                            </button>
                          ))}
                        </nav>
                      )}
                    </div>
                  </div>
                  {frame && (
                    <div className="gesture" aria-hidden="true">
                      <i />
                    </div>
                  )}
                </div>
              </div>
            </section>
          </>,
          root,
        )}
    </div>
  );
}
