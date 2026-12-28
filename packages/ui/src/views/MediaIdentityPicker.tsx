import ChoiceGroup from "../coast/ChoiceGroup";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import "../coast/viewing.css";
import LoadingLabel from "./LoadingLabel";
import { useState } from "react";
import { api } from "../lib/instances";
import { toSaviError } from "../lib/saviError";
import {
  identitySeason,
  parseMediaTitle,
  searchIdentity,
  type MediaHit,
  type MediaIdentity,
  type IdentitySeason,
} from "../lib/mediaIdentity";
import type { SaviError } from "../lib/saviError";
import FaultNotice from "./FaultNotice";

export default function MediaIdentityPicker({
  initialTitle,
  onChoose,
  onCancel,
  tvOnly = false,
}: {
  tvOnly?: boolean;
  initialTitle: string;
  onChoose(identity: MediaIdentity): void;
  onCancel(): void;
}) {
  const parsed = parseMediaTitle(initialTitle);
  const [query, setQuery] = useState(parsed.title);
  const [mediaType, setMediaType] = useState<"tv" | "movie">(
    !tvOnly && parsed.season === undefined && parsed.episode === undefined
      ? "movie"
      : "tv",
  );
  const [season, setSeason] = useState(parsed.season ?? 1);
  const [hits, setHits] = useState<MediaHit[]>([]);
  const [selected, setSelected] = useState<MediaHit | null>(null);
  const [episodes, setEpisodes] = useState<
    IdentitySeason["season"]["episodes"]
  >([]);
  const [error, setError] = useState<SaviError | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(
        toSaviError(e, {
          component: "ui.mediaIdentityPicker",
          code: "save_failed",
        }),
      );
    } finally {
      setBusy(false);
    }
  };
  const search = () =>
    run(async () => {
      setSelected(null);
      setEpisodes([]);
      setHits((await searchIdentity(api, query, mediaType)).results);
    });
  const chooseHit = (hit: MediaHit) =>
    run(async () => {
      setSelected(hit);
      setEpisodes([]);
      if (mediaType === "movie") {
        const movie = await api.getJson<{
          title: string;
          runtimeMinutes: number | null;
        }>(`/v2/media/movie/${hit.tmdbId}`);
        onChoose({
          mediaType,
          tmdbId: hit.tmdbId,
          title: movie.title,
          runtimeMinutes: movie.runtimeMinutes,
        });
      } else {
        const result = await identitySeason(api, hit.tmdbId, season);
        const exactEpisode =
          parsed.episode === undefined
            ? undefined
            : result.season.episodes.find(
                (episode) => episode.episodeNumber === parsed.episode,
              );
        if (exactEpisode) {
          onChoose({
            mediaType: "tv",
            tmdbId: hit.tmdbId,
            title: hit.title,
            season,
            episode: exactEpisode.episodeNumber,
            runtimeMinutes: exactEpisode.runtimeMinutes,
          });
          return;
        }
        setEpisodes(result.season.episodes);
      }
    });
  const input =
    "min-h-11 rounded-[10px] border border-border bg-surface-2 px-3 text-text";
  return (
    <ReadingDialog title="Match a title" onClose={onCancel}>
      <section aria-label="Match movie or episode" className="history-match">
        <label className="flex flex-col gap-1 text-sm">
          Title
          <input
            disabled={busy}
            className={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {!tvOnly && (
          <fieldset disabled={busy}>
            <legend>Type</legend>
            <ChoiceGroup
              kind="filter"
              label="Type"
              value={mediaType}
              options={[
                { value: "tv", label: "TV show" },
                { value: "movie", label: "Movie" },
              ]}
              onChange={(type) => {
                setMediaType(type);
                setHits([]);
                setEpisodes([]);
                setSelected(null);
                setError(null);
              }}
            />
          </fieldset>
        )}
        <div className="match-search">
          {mediaType === "tv" && (
            <label className="flex flex-col gap-1 text-sm">
              Season
              <input
                disabled={busy}
                className={`${input} w-24`}
                type="number"
                min={0}
                max={100}
                value={season}
                onChange={(e) => {
                  setSeason(Number(e.target.value));
                  setEpisodes([]);
                }}
              />
            </label>
          )}
          <button
            type="button"
            className={`${input} self-end`}
            disabled={busy || !query.trim()}
            onClick={() => void search()}
          >
            <Icon name="search" /> Search
          </button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-muted">
            <FaultNotice fault={error} />
          </p>
        )}
        {busy && (
          <p role="status" className="text-sm text-muted">
            <LoadingLabel>Looking up metadata…</LoadingLabel>
          </p>
        )}
        <ul
          hidden={!hits.length}
          className="flex max-h-52 flex-col gap-1 overflow-y-auto"
        >
          {hits.map((hit) => (
            <li key={hit.tmdbId}>
              <button
                type="button"
                disabled={busy}
                className="min-h-10 text-left text-sm text-accent"
                onClick={() => void chooseHit(hit)}
              >
                {hit.title}
                {hit.year ? ` (${hit.year})` : ""}
              </button>
            </li>
          ))}
        </ul>
        {selected && mediaType === "tv" && (
          <>
            <button
              type="button"
              className={input}
              disabled={busy}
              onClick={() => void chooseHit(selected)}
            >
              Load season {season}
            </button>
            <ul className="flex max-h-60 flex-col gap-1 overflow-y-auto">
              {episodes.map((ep) => (
                <li key={ep.episodeNumber}>
                  <button
                    type="button"
                    disabled={busy}
                    className="min-h-10 text-left text-sm text-accent"
                    onClick={() =>
                      onChoose({
                        mediaType: "tv",
                        tmdbId: selected.tmdbId,
                        title: selected.title,
                        season,
                        episode: ep.episodeNumber,
                        runtimeMinutes: ep.runtimeMinutes,
                      })
                    }
                  >
                    Episode {ep.episodeNumber}
                    {ep.name ? `: ${ep.name}` : ""}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </ReadingDialog>
  );
}
