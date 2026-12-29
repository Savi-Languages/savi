import SearchField from "./SearchField";
import { StudioPageHeading } from "../coast/studio/PageHeading";
import ShortcutRow from "../coast/studio/ShortcutRow";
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
    ["Practice", "Study", "practice"],
    ["Starting vocabulary", "Languages", "vocabulary"],
    ["Import", "Import", "go:add"],
    ["Downloads", "Download", "go:offline"],
    ["Progress sync", "StreakIcon", "sync"],
    ["Settings", "Settings", "settings"],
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
            <StudioPageHeading title="More">
              <button
                type="button"
                className="ib soft"
                aria-label="Search More"
                data-command="search"
              >
                <Glyph name="Find" />
              </button>
            </StudioPageHeading>
            {search !== undefined ? (
              <SearchField
                className="search"
                icon={<Glyph name="Find" />}
                input={{
                  "aria-label": "Search More",
                  autoFocus: true,
                  value: search,
                  onChange: (e) => setSearch(e.target.value),
                }}
              />
            ) : (
              <ShortcutRow
                command="go:language"
                art={initials || lang.toUpperCase()}
                artClassName="more-user"
              >
                {name || langName(lang)}
                <small>{name ? langName(lang) : "Learning language"}</small>
              </ShortcutRow>
            )}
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
