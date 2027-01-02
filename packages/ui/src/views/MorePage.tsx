import CoastInlet from "./CoastInlet";
import SearchField from "./SearchField";
import { StudioPageHeading } from "../coast/studio/PageHeading";
import ShortcutRow from "../coast/studio/ShortcutRow";
import Icon from "./Icon";
import { useRef, useState } from "react";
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
  const searchButton = useRef<HTMLButtonElement>(null);
  const [search, setSearch] = useState<string>();
  const links = [
    ["Import", "Import", "go:add", "book text audio video drive history"],
    ["Downloads", "Download", "go:offline", "offline local copies"],
    ["Practice", "Study", "practice", "speak listen conversation"],
    ["Starting vocabulary", "Languages", "vocabulary", "known words anki"],
    ["Progress sync", "StreakIcon", "sync", "cloud backup"],
    ["Settings", "Settings", "settings", "account preferences night mode"],
  ] as const;
  const rows = links.filter(
    ([title, , , keywords]) =>
      (lang === "ja" || title !== "Starting vocabulary") &&
      (title + " " + keywords)
        .toLowerCase()
        .includes(search?.trim().toLowerCase() ?? ""),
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
          <div className="page moveTarget more-page">
            <StudioPageHeading title="More">
              <button
                type="button"
                className="ib soft"
                ref={searchButton}
                aria-label="Search More"
                data-command="search"
                aria-expanded={search !== undefined}
              >
                {search === undefined ? (
                  <Glyph name="Find" />
                ) : (
                  <Icon name="x" />
                )}
              </button>
            </StudioPageHeading>
            {search !== undefined ? (
              <SearchField
                className="search"
                icon={<Glyph name="Find" />}
                input={{
                  "aria-label": "Search More",
                  autoFocus: true,
                  placeholder: "Search More",
                  onKeyDown: (event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setSearch(undefined);
                      searchButton.current?.focus();
                    }
                  },
                  value: search,
                  onChange: (e) => setSearch(e.target.value),
                }}
              />
            ) : (
              <button
                type="button"
                className="inlet-panel more-profile"
                data-command="go:language"
              >
                <CoastInlet />
                <span className="more-initials" aria-hidden="true">
                  {initials || lang.toUpperCase()}
                </span>
                <strong>{name || langName(lang)}</strong>
                <span className="more-language">
                  {name ? langName(lang) : "Learning language"}
                  <Glyph name="Chevron" />
                </span>
              </button>
            )}
            <div
              className={search === undefined ? "more-options" : "more-results"}
            >
              {rows.map(([title, icon, cmd]) => (
                <ShortcutRow
                  key={cmd}
                  command={cmd}
                  art={
                    icon === "StreakIcon" ? (
                      <Icon name="refresh" size={20} />
                    ) : icon === "Study" ? (
                      <Icon name="headphones" size={20} />
                    ) : (
                      <Glyph name={icon} />
                    )
                  }
                >
                  {title}
                </ShortcutRow>
              ))}
              {!rows.length && (
                <p role="status" className="hint">
                  No matches
                </p>
              )}
            </div>
          </div>
        </div>
      </CoastPage>
      {panel && (
        <ReadingDialog
          title={links.find((row) => row[2] === panel)?.[0] ?? "More"}
          onClose={() => setPanel("")}
        >
          {panel === "sync" && <ProgressSyncPanel />}
          {panel === "vocabulary" && (
            <div className="vocabulary-start">
              <div className="inlet-panel">
                <CoastInlet subject="book" />
                <strong>{langName(lang)}</strong>
                <p>Start with the words you already know.</p>
              </div>
              <VocabularySetup />
            </div>
          )}
        </ReadingDialog>
      )}
    </>
  );
}
