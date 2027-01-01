import { useState } from "react";
import { readingAccountScope } from "../lib/readingRepository";
import { useAppLang } from "../lib/appLang";
import { navigate } from "../lib/navigation";
import AddSimulationFlow from "./AddSimulationFlow";
import Icon from "./Icon";
import "./catalogPicks.css";

function hiddenIds(key: string) {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(ids))
      return new Set<string>(
        ids.filter(
          (id) => typeof id === "string" && /^(movie|tv):\d+$/.test(id),
        ),
      );
  } catch {
    // Storage may be unavailable. Hiding still works for this session.
  }
  return new Set<string>();
}

export default function CatalogPicks({ format }: { format: string }) {
  const key = JSON.stringify([
    "soak.picks.catalog",
    readingAccountScope(),
    useAppLang(),
  ]);
  const [open, show] = useState(false);
  const [hidden, set] = useState(() => hiddenIds(key));
  const [temporary, warn] = useState(false);

  function save(ids: Set<string>) {
    set(ids);
    try {
      localStorage.setItem(key, JSON.stringify([...ids]));
      warn(false);
    } catch {
      warn(true);
    }
  }

  return (
    <>
      <section className="catalog-picks" aria-label="Beyond your library">
        <div>
          <h2>Beyond your library</h2>
          <p>Find a show or film and preview its difficulty.</p>
        </div>
        <button onClick={() => show(true)}>
          <Icon name="search" size={18} />
          Search catalog
        </button>
      </section>
      {open && (
        <AddSimulationFlow
          mediaType={format === "movies" ? "movie" : "tv"}
          prefill={null}
          catalog={{
            hidden,
            temporary,
            hide: (id) => save(new Set(hidden).add(id)),
            restore: (matches) =>
              save(new Set([...hidden].filter((id) => !matches.has(id)))),
          }}
          onClose={() => show(false)}
          onDone={({ mediaType }) => {
            show(false);
            navigate({
              page: "media",
              tab: mediaType === "movie" ? "movies" : "shows",
            });
          }}
        />
      )}
    </>
  );
}
