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

      <div className="library-shelves" role="group" aria-label="Library">
        <button
          type="button"
          aria-pressed={!books}
          onClick={() =>
            books && navigate({ page: "relisten" }, { replace: true })
          }
        >
          <Icon name="headphones" size={18} /> Shows
        </button>
        <button
          type="button"
          aria-pressed={books}
          onClick={() =>
            !books && navigate({ page: "reading" }, { replace: true })
          }
        >
          <Icon name="book" size={18} /> Books
        </button>
      </div>
    </>
  );
}
