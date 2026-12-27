import ChoiceGroup from "../coast/ChoiceGroup";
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
              <select
                className="library-language"
                aria-label="Show language"
                value={shelf}
                onChange={(event) =>
                  navigate(
                    event.target.value === "all"
                      ? { page: "reading", shows: true }
                      : { page: "relisten" },
                    { replace: true },
                  )
                }
              >
                <option value="shows">{langName(lang)}</option>
                <option value="all">All languages</option>
              </select>
            </div>
          )
        }
      />

      <ChoiceGroup
        className="library-shelves"
        kind="filter"
        label="Library"
        value={books ? "books" : "shows"}
        options={[
          { value: "shows", label: "Shows" },
          { value: "books", label: "Books" },
        ]}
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
