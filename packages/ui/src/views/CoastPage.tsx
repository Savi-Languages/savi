import LearningLanguage from "./LearningLanguage";
import AddToSoak from "./AddToSoak";
import Icon from "./Icon";
import { useEffect, useState, useMemo, type ReactNode } from "react";
import { Studio } from "./Studio";
import { languageLabel } from "../coast/languageLabel";
import { useAppLang } from "../lib/appLang";

import { navigate } from "../lib/navigation";
import { ReadingRepository } from "../lib/readingRepository";
import ReadingDialog from "./ReadingDialog";
import ReadingImport from "./ReadingImport";
import type { Screen } from "../coast/studio/model";

const palette = () =>
  document.documentElement.dataset.coast === "light"
    ? ("light" as const)
    : ("dark" as const);

export default function CoastPage({
  page,
  children,
  content,
  onCommand,
  onPeriod,
  onSeek,
}: {
  page: Screen;
  children: ReactNode;
  content?: ReactNode;
  onCommand: (cmd: string) => void;
  onPeriod?: (days: number) => void;
  onSeek?: (seconds: number) => void;
}) {
  const [panel, setPanel] = useState("");
  const lang = useAppLang();
  const [theme, setTheme] = useState(palette);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(palette()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-coast"],
    });
    return () => observer.disconnect();
  }, []);
  const repo = useMemo(
    () =>
      panel === "go:add" || panel === "import" ? new ReadingRepository() : null,
    [panel],
  );
  const ImportPanel = panel === "import" ? ReadingImport : AddToSoak;
  function command(cmd: string) {
    switch (cmd) {
      case "go:add":
      case "go:language":
      case "go:showOptions":
        setPanel(cmd);
        break;

      case "root:shows":
        navigate({ page: "relisten" }, { replace: true });
        break;
      case "statsView:stats":
        navigate({ page: "stats" }, { replace: true });
        break;
      case "shelf:shows":
        navigate({ page: "relisten" }, { replace: true });
        break;
      case "go:offline":
        navigate({ page: "reading", downloads: true });
        break;
      case "shelf:books":
        navigate({ page: "reading" }, { replace: true });
        break;
      case "go:review":
        navigate({ page: "review" }, { replace: true });
        break;
      case "statsView:vocabulary":
        navigate({ page: "stats", tab: "words" }, { replace: true });
        break;
      case "statsView:saved":
        navigate({ page: "stats", tab: "saved" }, { replace: true });
        break;
      default:
        onCommand(cmd);
    }
  }
  return (
    <>
      <Studio
        theme={theme}
        content={content}
        page={page}
        onCommand={command}
        onPeriod={onPeriod}
        onSeek={onSeek}
      >
        {children}
      </Studio>
      {repo && (
        <ImportPanel
          lang={lang}
          repository={repo}
          onClose={() => setPanel("")}
          onAdded={(bookId) => navigate({ page: "reading", bookId })}
        />
      )}
      {panel === "go:language" && (
        <LearningLanguage close={() => setPanel("")} />
      )}
      {panel === "go:showOptions" && (
        <ReadingDialog
          title="Show options"
          onClose={() => setPanel("")}
          footer={
            <button className="coast-sheet-done" onClick={() => setPanel("")}>
              Done
            </button>
          }
        >
          <label className="coast-sheet-row show-option">
            <span>Show language</span>
            <select
              aria-label="Show language"
              defaultValue="shows"
              onChange={(e) => {
                if (e.target.value === "all")
                  navigate({ page: "reading", shows: true }, { replace: true });
                setPanel("");
              }}
            >
              <option value="shows">{languageLabel(lang)}</option>
              <option value="all">All languages</option>
            </select>
          </label>
          <button
            className="coast-sheet-row show-option"
            onClick={() => navigate({ page: "relisten", showKey: "" })}
          >
            <Icon name="folder" />
            <span>
              Unsorted recordings<small>Recordings without a show</small>
            </span>
          </button>
          <button
            className="coast-sheet-row show-option"
            onClick={() => setPanel("import")}
          >
            <Icon name="plus" />
            <span>Import a transcript</span>
          </button>
          <button
            className="coast-sheet-row show-option"
            onClick={() => navigate({ page: "settings", drive: true })}
          >
            <Icon name="cloud" />
            <span>
              Audio sync<small>Manage your Google Drive connection</small>
            </span>
          </button>
        </ReadingDialog>
      )}
    </>
  );
}
