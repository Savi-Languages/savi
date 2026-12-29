import ShowLanguageSelect from "./ShowLanguageSelect";
import LibraryShelves from "./LibraryShelves";
import type { ReactNode } from "react";
import { langName, useAppLang } from "../lib/appLang";
import { navigate } from "../lib/navigation";
import Icon from "./Icon";
import PageHeader from "./PageHeader";
import "./library.css";

/** Both shelves share one destination. Keep the old paths for bookmarks. */
export default function LibraryHeader({
  shelf,
  actions,
}: {
  shelf: "books" | "shows" | "all";
  actions?: ReactNode;
}) {
  const lang = useAppLang();
  const books = shelf === "books";
  return (
    <>
      <PageHeader
        title="Library"
        actions={
          books ? (
            actions
          ) : (
            <div className="library-locale">
              <Icon name="globe" size={17} />
              <ShowLanguageSelect
                className="library-language"
                value={shelf}
                currentLabel={langName(lang)}
              />
            </div>
          )
        }
      />

      <LibraryShelves
        className="library-shelves"
        value={books ? "books" : "shows"}
        onChange={(value) =>
          navigate(
            value === "books" ? { page: "reading" } : { page: "relisten" },
            { replace: true },
          )
        }
      />
    </>
  );
}
