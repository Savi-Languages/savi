import Icon from "./Icon";
import { useState } from "react";
import { Glyph } from "../coast/studio/Glyph";
import { navigate } from "../lib/navigation";
import { langName, useAppLang } from "../lib/appLang";
import CoastPage from "./CoastPage";
import ReadingDialog from "./ReadingDialog";
import ProgressSyncPanel from "./ProgressSyncPanel";
import VocabularySetup from "./VocabularySetup";

export default function MorePage({ email }: { email?: string }) {
  const name = email?.split("@")[0];
  const initials = name?.slice(0, 2).toUpperCase();
  const lang = useAppLang();
  const [panel, setPanel] = useState("");
  const [search, setSearch] = useState<string>();
  const links = [
    ["Practice", "Study", "practice", ""],
    ["Starting vocabulary", "Languages", "vocabulary", ""],
    ["Import", "Import", "go:add", ""],
    ["Downloads", "Download", "go:offline", ""],
    ["Progress sync", "StreakIcon", "sync", ""],
    ["Settings", "Settings", "settings", ""],
  ] as const;
  const rows = links.filter(
    ([title]) =>
      (lang === "ja" || title !== "Starting vocabulary") &&
      title.toLowerCase().includes(search?.toLowerCase() ?? ""),
  );
  return (
    <>
      <CoastPage
        page="home"
        onCommand={(cmd) => {
          if (cmd === "search")
            setSearch(search === undefined ? "" : undefined);
          else if (cmd === "practice")
            navigate({ page: "review", section: "immersion" });
          else if (cmd === "settings") navigate({ page: "settings" });
          else setPanel(cmd);
        }}
      >
        <div className="scroll">
          <div className="page moveTarget">
            <header className="pagehead">
              <div className="titlepair">
                <h1>More</h1>
                <button
                  className="ib soft"
                  aria-label="Search More"
                  data-command="search"
                >
                  <Glyph name="Find" />
                </button>
              </div>
            </header>
            {search !== undefined ? (
              <div className="search">
                <Glyph name="Find" />
                <input
                  aria-label="Search More"
                  autoFocus
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            ) : (
              <button className="more-link" data-command="go:language">
                <span className="more-user">
                  {initials || lang.toUpperCase()}
                </span>
                <strong>
                  {name || langName(lang)}
                  <small>{name ? langName(lang) : "Learning language"}</small>
                </strong>
                <Glyph name="Step" />
              </button>
            )}
            {rows.map(([title, icon, cmd, desc]) => (
              <button className="more-link" key={cmd} data-command={cmd}>
                <span>
                  {icon === "StreakIcon" ? (
                    <Icon name="refresh" size={20} />
                  ) : icon === "Study" ? (
                    <Icon name="headphones" size={20} />
                  ) : (
                    <Glyph name={icon} />
                  )}
                </span>
                <strong>
                  {title}
                  {desc && <small>{desc}</small>}
                </strong>
                <Glyph name="Step" />
              </button>
            ))}
            {!rows.length && <p className="hint">No matches</p>}
          </div>
        </div>
      </CoastPage>
      {panel && (
        <ReadingDialog
          title={links.find((row) => row[2] === panel)?.[0] ?? "More"}
          onClose={() => setPanel("")}
        >
          {panel === "sync" && <ProgressSyncPanel />}
          {panel === "vocabulary" && <VocabularySetup />}
        </ReadingDialog>
      )}
    </>
  );
}
