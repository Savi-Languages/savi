import LoadingLabel from "./LoadingLabel";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatDateTime, formatDuration } from "../lib/format";
import { daemonApi as api } from "../lib/instances";
import { type SaviError, toSaviError } from "../lib/saviError";
import type { EpisodeSummary, TakeSummary, TakesResponse } from "../lib/types";
import FaultNotice from "./FaultNotice";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";

interface Props {
  episode: EpisodeSummary;
  onBack(): void;
}

export default function TakesView({ episode, onBack }: Props) {
  return (
    <CaptureSelection key={episode.id} episode={episode} onBack={onBack} />
  );
}

function CaptureSelection({ episode, onBack }: Props) {
  const [data, setData] = useState<TakesResponse | null>(null);
  const [loadError, setLoadError] = useState<SaviError | null>(null);
  const [actionError, setActionError] = useState<SaviError | null>(null);
  const [priority, setPriority] = useState<string[] | null>(null);
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const [removing, setRemoving] = useState<TakeSummary | null>(null);
  const [busy, setBusy] = useState<"delete" | "rebuild" | null>(null);
  const [status, setStatus] = useState("");
  const request = useRef(0);
  const mounted = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const playing = useRef<HTMLAudioElement | null>(null);
  const players = useRef(new Map<string, HTMLAudioElement>());
  const [preview, setPreview] = useState<string | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const load = useCallback(() => {
    const attempt = ++request.current;
    setLoadError(null);
    void api
      .getTakes(episode.id)
      .then((r) => {
        if (attempt === request.current) setData(r);
      })
      .catch((e: unknown) => {
        if (attempt === request.current)
          setLoadError(
            toSaviError(e, {
              component: "ui.takesView",
              code: "captures_unloadable",
            }),
          );
      });
  }, [episode.id]);
  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
      request.current++;
      playing.current?.pause();
    };
  }, [load]);

  const saved = data?.takes ?? [];
  // Keep the capture number stable when its priority or enabled state changes.
  const numbers = new Map(
    [...saved]
      .sort(
        (a, b) =>
          a.createdAtMs - b.createdAtMs || a.takeId.localeCompare(b.takeId),
      )
      .map((t, i) => [t.takeId, i + 1]),
  );
  const ranks = new Map(priority?.map((id, i) => [id, i]));
  const ordered = priority
    ? [...saved].sort(
        (a, b) =>
          (ranks.get(a.takeId) ?? priority.length) -
          (ranks.get(b.takeId) ?? priority.length),
      )
    : saved;
  const takes = ordered.map((t) => ({
    ...t,
    enabled: flags[t.takeId] ?? t.enabled,
  }));
  const enabled = takes.filter((t) => t.enabled);
  const dirty = takes.some(
    (t, i) => t.takeId !== saved[i].takeId || t.enabled !== saved[i].enabled,
  );
  function edit() {
    setActionError(null);
    setStatus("");
  }
  function move(index: number, delta: number) {
    const order = takes.map((t) => t.takeId);
    const to = index + delta;
    if (to < 0 || to >= order.length) return;
    [order[index], order[to]] = [order[to], order[index]];
    edit();
    setPriority(order.every((id, i) => id === saved[i].takeId) ? null : order);
  }
  function playPreview(id: string) {
    const audio = players.current.get(id);
    if (!audio) return;
    playing.current?.pause();
    playing.current = audio;
    setPreview(id);
    setPreviewFailed(false);
    if (audio.error) audio.load();
    void audio.play().catch((e: unknown) => {
      if (
        playing.current === audio &&
        !(e instanceof DOMException && e.name === "AbortError")
      )
        setPreviewFailed(true);
    });
  }
  async function rebuild() {
    if (busy || !data || !dirty || !enabled.length) return;
    setBusy("rebuild");
    edit();
    try {
      const result = await api.selectTakes(episode.id, {
        order: takes.map((t) => t.takeId),
        enabled: Object.fromEntries(takes.map((t) => [t.takeId, t.enabled])),
      });
      if (!mounted.current) return;
      setData({ ...data, takes });
      setFlags({});
      setPriority(null);
      setStatus(
        `Rebuilt with ${result.totalLines} ` +
          (result.totalLines === 1 ? "line." : "lines."),
      );
      load();
    } catch (e) {
      setActionError(
        toSaviError(e, {
          component: "ui.takesView",
          code: "capture_rebuild_failed",
        }),
      );
    } finally {
      if (mounted.current) setBusy(null);
    }
  }
  async function remove() {
    if (busy || !removing || !data) return;
    const id = removing.takeId;
    setBusy("delete");
    edit();
    try {
      await api.deleteTake(episode.id, id);
      if (!mounted.current) return;
      if (preview === id) {
        playing.current?.pause();
        playing.current = null;
        setPreview(null);
      }
      const remaining = saved.filter((t) => t.takeId !== id);
      setData({
        ...data,
        takes: remaining,
        episodeMaxMs: Math.max(0, ...remaining.map((t) => t.durationMs)),
      });
      setStatus("Capture removed.");
      setRemoving(null);
      // The previous focus target went away with its capture.
      requestAnimationFrame(() =>
        heading.current?.focus({ preventScroll: true }),
      );
      load();
    } catch (e) {
      setActionError(
        toSaviError(e, {
          component: "ui.takesView",
          code: "capture_delete_failed",
        }),
      );
    } finally {
      if (mounted.current) setBusy(null);
    }
  }
  const closeRemoval = () => {
    if (busy) return;
    setRemoving(null);
    setActionError(null);
  };
  return (
    <div className="screen">
      <header className="topbar">
        <button className="icon-btn" aria-label="Back" onClick={onBack}>
          ‹
        </button>
        <h1 className="topbar-title" ref={heading} tabIndex={-1}>
          Choose capture
        </h1>
      </header>
      <main className="takes-body">
        <div className="capture-summary">
          <h2>{episode.title}</h2>
          {takes.length > 1 && (
            <p>The highest enabled capture plays where recordings overlap.</p>
          )}
        </div>
        {loadError && (
          <div className="capture-fault">
            <FaultNotice fault={loadError} />
            <button className="linklike" onClick={load}>
              Reload captures
            </button>
          </div>
        )}
        {!data && !loadError && (
          <p role="status">
            <LoadingLabel>Loading captures…</LoadingLabel>
          </p>
        )}
        {data && !saved.length && <p>No captures saved for this episode.</p>}
        <ol className="takes-list" aria-label="Captures by priority">
          {takes.map((take, i) => {
            const id = take.takeId;
            const name = "Capture " + numbers.get(id);
            const previewAction =
              preview === id ? "Close preview of" : "Preview";
            // Deletion rebuilds the saved selection on the server.
            const canRemove =
              saved.length > 1 &&
              saved.some((t) => t.takeId !== id && t.enabled);
            return (
              <li key={id} className="take-card">
                <div className="take-head">
                  <div className="take-id">
                    <h3 className="take-name">
                      {name}
                      {enabled.length > 1 && enabled[0].takeId === id && (
                        <span className="take-win">First choice</span>
                      )}
                    </h3>
                    <span className="take-sub">
                      {formatDateTime(take.createdAtMs)} · ends at{" "}
                      {formatDuration(take.durationMs)}
                    </span>
                  </div>
                  <label className="take-toggle">
                    <input
                      type="checkbox"
                      checked={take.enabled}
                      disabled={!!busy}
                      aria-label={`Use ${name.toLowerCase()}`}
                      onChange={() => {
                        edit();
                        setFlags((prev) => {
                          const next = { ...prev };
                          if (
                            saved.find((t) => t.takeId === id)?.enabled ===
                            !take.enabled
                          )
                            delete next[id];
                          else next[id] = !take.enabled;
                          return next;
                        });
                      }}
                    />
                    <span>{take.enabled ? "On" : "Off"}</span>
                  </label>
                </div>
                <CoverageBar
                  ranges={take.coveredRanges}
                  max={data?.episodeMaxMs ?? 0}
                  on={take.enabled}
                />
                <div className="take-actions">
                  <button
                    type="button"
                    className="take-preview"
                    aria-label={previewAction + " " + name.toLowerCase()}
                    aria-expanded={preview === id}
                    aria-controls={"capture-audio-" + encodeURIComponent(id)}
                    onClick={() => {
                      if (preview !== id) return playPreview(id);
                      playing.current?.pause();
                      playing.current = null;
                      setPreview(null);
                    }}
                  >
                    <Icon name="headphones" size={18} /> Preview
                  </button>
                  <div className="take-reorder">
                    <button
                      className="mini-btn"
                      disabled={!!busy || i === 0}
                      aria-label={`Move ${name.toLowerCase()} up`}
                      onClick={() => move(i, -1)}
                    >
                      ↑
                    </button>
                    <button
                      className="mini-btn"
                      disabled={!!busy || i === takes.length - 1}
                      aria-label={`Move ${name.toLowerCase()} down`}
                      onClick={() => move(i, 1)}
                    >
                      ↓
                    </button>
                  </div>
                  <button
                    type="button"
                    className="mini-btn danger"
                    aria-label={`Remove ${name.toLowerCase()}`}
                    disabled={!!busy || !canRemove}
                    title={
                      canRemove
                        ? "Remove capture"
                        : "Keep one saved capture enabled"
                    }
                    onClick={(event) => {
                      event.currentTarget.focus({ preventScroll: true });
                      edit();
                      setRemoving(take);
                    }}
                  >
                    <Icon name="trash" size={18} />
                  </button>
                  <audio
                    className="take-audio"
                    controls
                    preload="none"
                    id={"capture-audio-" + encodeURIComponent(id)}
                    hidden={preview !== id}
                    aria-label={`${name} audio`}
                    ref={(el) => {
                      if (el) players.current.set(id, el);
                      else players.current.delete(id);
                    }}
                    onError={(e) => {
                      if (playing.current === e.currentTarget)
                        setPreviewFailed(true);
                    }}
                    src={api.takeAudioUrl(episode.id, id)}
                  />
                  {preview === id && previewFailed && (
                    <div className="take-preview-fault" role="status">
                      Preview unavailable.
                      <button
                        className="linklike"
                        onClick={() => playPreview(id)}
                      >
                        Retry audio
                      </button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </main>
      {(dirty || status || (actionError && !removing)) && (
        <footer className="takes-foot">
          {actionError && !removing && (
            <div className="capture-fault">
              <FaultNotice fault={actionError} />
              <button className="linklike" onClick={load}>
                Refresh captures
              </button>
            </div>
          )}
          {status && (
            <p role="status" className="takes-status">
              {status}
            </p>
          )}
          {dirty && !enabled.length && (
            <p className="takes-warn" role="status">
              Enable a capture to rebuild this episode.
            </p>
          )}
          {dirty && (
            <button
              className="primary-btn"
              onClick={() => void rebuild()}
              disabled={!!busy || !enabled.length}
            >
              {busy === "rebuild" ? (
                <LoadingLabel>Rebuilding…</LoadingLabel>
              ) : (
                "Rebuild episode"
              )}
            </button>
          )}
        </footer>
      )}
      {removing && (
        <ReadingDialog
          title="Remove capture?"
          onClose={closeRemoval}
          footer={
            <div className="capture-remove-actions">
              <button disabled={!!busy} onClick={closeRemoval}>
                Cancel
              </button>
              <button
                className="danger"
                disabled={!!busy}
                onClick={() => void remove()}
              >
                {busy === "delete" ? (
                  <LoadingLabel>Removing…</LoadingLabel>
                ) : (
                  "Remove capture"
                )}
              </button>
            </div>
          }
        >
          <p>
            Removing capture {numbers.get(removing.takeId)} deletes its audio
            and rebuilds the episode from the remaining captures.
          </p>
          {actionError && <FaultNotice fault={actionError} />}
        </ReadingDialog>
      )}
    </div>
  );
}

/** A horizontal bar showing a take's covered media-time ranges over the
 * episode's full known length. Dim when the take is disabled. */
function CoverageBar({
  ranges,
  max,
  on,
}: {
  ranges: [number, number][];
  max: number;
  on: boolean;
}) {
  const span = Math.max(1, max);
  return (
    <div className="cov-bar" aria-hidden="true">
      {ranges.map(([start, end], i) => (
        <span
          key={i}
          className={["cov-seg", on ? "" : "off"].filter(Boolean).join(" ")}
          style={{
            left: `${(start / span) * 100}%`,
            width: `${(Math.max(0, end - start) / span) * 100}%`,
          }}
        />
      ))}
    </div>
  );
}
