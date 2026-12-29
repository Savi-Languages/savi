import type { SimFilters, SimSort, SimSortKey } from "../../lib/showSim";

export const SORT_LABELS: Record<SimSortKey, string> = {
  gainPerHour: "Gain per hour",
  knownRatio: "Known words",
  wordsPerMinute: "Speaking speed",
  rating: "Rating",
};

export const MEDIA_OPTIONS = [
  { value: "shows", label: "Shows" },
  { value: "movies", label: "Movies" },
] as const;

export function SortFilterBar({
  sort,
  onSort,
  filters,
  onFilters,
  genres,
}: {
  sort: SimSort;
  onSort(sort: SimSort): void;
  filters: SimFilters;
  onFilters(filters: SimFilters): void;
  genres: string[];
}) {
  const numeric = (value: string): number | null => {
    const parsed = Number(value);
    return value.trim() === "" || Number.isNaN(parsed) ? null : parsed;
  };

  return (
    <div className="media-filters">
      <div className="media-sort">
        <label htmlFor="media-sort-key">Sort by</label>
        <select
          id="media-sort-key"
          value={sort.key}
          onChange={(e) =>
            onSort({ ...sort, key: e.target.value as SimSortKey })
          }
          className={
            "rounded-md border border-border bg-surface px-2 py-1 text-text"
          }
        >
          {(Object.keys(SORT_LABELS) as SimSortKey[]).map((key) => (
            <option key={key} value={key}>
              {SORT_LABELS[key]}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() =>
            onSort({ ...sort, dir: sort.dir === "desc" ? "asc" : "desc" })
          }
          title={sort.dir === "desc" ? "Highest first" : "Lowest first"}
          aria-label={
            sort.dir === "desc" ? "Sort lowest first" : "Sort highest first"
          }
          className="rounded-md border border-border px-2 py-1 text-text"
        >
          {sort.dir === "desc" ? "↓" : "↑"}
        </button>
      </div>

      {genres.length > 0 && (
        <label className="flex items-center gap-1.5 text-muted">
          Genre
          <select
            value={filters.genres[0] ?? ""}
            onChange={(e) =>
              onFilters({
                ...filters,
                genres: e.target.value === "" ? [] : [e.target.value],
              })
            }
            className={
              "rounded-md border border-border bg-surface px-2 py-1 text-text"
            }
          >
            <option value="">any</option>
            {genres.map((genre) => (
              <option key={genre} value={genre}>
                {genre}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="flex items-center gap-1.5 text-muted">
        Minimum known (%)
        <input
          type="number"
          min={0}
          max={100}
          placeholder="—"
          value={
            filters.minKnownRatio === null
              ? ""
              : Math.round(filters.minKnownRatio * 100)
          }
          onChange={(e) => {
            const pct = numeric(e.target.value);
            onFilters({
              ...filters,
              minKnownRatio: pct === null ? null : pct / 100,
            });
          }}
          className={
            "w-16 rounded-md border border-border bg-surface px-2 py-1 " +
            "text-text"
          }
        />
      </label>

      <label className="flex items-center gap-1.5 text-muted">
        Maximum words/min
        <input
          type="number"
          min={0}
          placeholder="—"
          value={filters.maxWpm ?? ""}
          onChange={(e) =>
            onFilters({ ...filters, maxWpm: numeric(e.target.value) })
          }
          className={
            "w-16 rounded-md border border-border bg-surface px-2 py-1 " +
            "text-text"
          }
        />
      </label>

      <label className="flex items-center gap-1.5 text-muted">
        Minimum rating
        <input
          type="number"
          min={0}
          max={10}
          step={0.5}
          placeholder="—"
          value={filters.minRating ?? ""}
          onChange={(e) =>
            onFilters({ ...filters, minRating: numeric(e.target.value) })
          }
          className={
            "w-16 rounded-md border border-border bg-surface px-2 py-1 " +
            "text-text"
          }
        />
      </label>
    </div>
  );
}
