import { pauseForTakePreview } from "../lib/nowPlaying";
import ReviewLineMeaning from "./ReviewLineMeaning";
import "../coast/captures.css";
import { captureCoverage } from "../lib/captureCoverage";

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
  withMiniPlayer?: boolean;
  onChanged?(): void;
  onBack(): void;
}

export default function TakesView(props: Props) {
  return <CaptureSelection key={props.episode.id} {...props} />;
}

function CaptureSelection({
  episode,
  onBack,
  onChanged,
  withMiniPlayer,
}: Props) {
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
  const [confirm, setConfirm] = useState(false);
  const [paused, setPaused] = useState(true);
  const [translated, showTranslation] = useState(false);
  const [snippet, setSnippet] = useState("");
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
    if (busy || !data || !enabled.length) return;
    setConfirm(false);
    setBusy("rebuild");
    edit();
    try {
      const result = await api.selectTakes(episode.id, {
        order: takes.map((t) => t.takeId),
        enabled: Object.fromEntries(takes.map((t) => [t.takeId, t.enabled])),
      });
      onChanged?.();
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
      onChanged?.();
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

  const max = data?.episodeMaxMs ?? 0;
  const sections = captureCoverage(takes, max);
  const available = sections.reduce(
    (n, s) => (s.id ? n + s.end - s.start : n),
    0,
  );
  const current = takes.find((t) => t.takeId === preview);
  const color = (id: string) => (numbers.get(id) === 2 ? "second" : "");
  function closePreview() {
    playing.current?.pause();
    playing.current = null;
    setPreview(null);
    setPaused(true);
  }
  function openPreview(take: TakeSummary) {
    setPreview(take.takeId);
    setPreviewFailed(false);
    setSnippet("");
    showTranslation(false);
  }
  useEffect(() => {
    if (!preview) return;
    let active = true;
    void api
      .getSidecar(episode.id)
      .then((r) => {
        if (!active) return;
        const row = saved.find((t) => t.takeId === preview);
        const match = r.lines.find((l) =>
          row?.coveredRanges.some(
            ([a, b]) => a <= l.sourceStartMs && l.sourceStartMs < b,
          ),
        );
        setSnippet(match?.text ?? "");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [episode.id, preview, saved]);
  const summary = (
    <section className="capture-total">
      <div>
        <strong>
          {available === max && max > 0
            ? "Full episode covered"
            : "Covered audio"}
        </strong>
        <span>{clock(available)}</span>
      </div>
      <div className="capture-strip">
        {sections.map((s) => (
          <span
            key={s.start}
            className={s.id ? color(s.id) : "empty"}
            style={{ flex: s.end - s.start }}
          >
            {s.id && numbers.get(s.id)}
          </span>
        ))}
      </div>
      <p>First enabled capture wins in overlaps.</p>
    </section>
  );
  return (
    <div
      className={
        withMiniPlayer
          ? "screen capture-page with-mini-player"
          : "screen capture-page"
      }
    >
      <main className="capture-main">
        <button aria-label="Back" onClick={onBack}>
          <Icon name="back" size={20} />
        </button>
        <div className="capture-title">
          <h1 ref={heading} tabIndex={-1}>
            Choose captures
          </h1>
          <button
            aria-label="Preview first enabled capture"
            disabled={!enabled.length}
            onClick={() => openPreview(enabled[0])}
          >
            <Icon name="headphones" size={20} />
          </button>
        </div>
        {data && !!takes.length && summary}
        {loadError && <FaultNotice fault={loadError} />}
        {!data && !loadError && (
          <p role="status">
            <LoadingLabel>Loading captures…</LoadingLabel>
          </p>
        )}
        {data && !saved.length && <p>No captures saved for this episode.</p>}
        <div className="capture-title">
          <h2>In priority order</h2>
          <button
            aria-label="Refresh captures"
            disabled={!!busy}
            onClick={() => {
              edit();
              load();
            }}
          >
            Refresh <Icon name="refresh" size={16} />
          </button>
        </div>
        <ol aria-label="Captures by priority">
          {takes.map((take, i) => {
            const id = take.takeId;
            const name = "Capture " + numbers.get(id);
            const canRemove = saved.some((t) => t.takeId !== id && t.enabled);
            return (
              <li key={id} className={color(id)}>
                <div className="capture-controls">
                  <button
                    className="capture-play"
                    aria-label={"Preview " + name.toLowerCase()}
                    onClick={() => openPreview(take)}
                  >
                    <strong>
                      <Icon name="play" size={14} /> {name}
                    </strong>
                    <span>{interval(take)}</span>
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

                  <label>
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
                  </label>
                </div>
                <CoverageBar
                  ranges={take.coveredRanges}
                  max={max}
                  on={take.enabled}
                />
              </li>
            );
          })}
        </ol>
        {actionError && !removing && <FaultNotice fault={actionError} />}
        {status && <p role="status">{status}</p>}
        {!!takes.length && !enabled.length && (
          <p role="status">Enable a capture to rebuild this episode.</p>
        )}
        {!!takes.length && (
          <button
            className="capture-primary"
            onClick={() => setConfirm(true)}
            disabled={!!busy || !enabled.length || max <= 0 || !available}
          >
            <Icon name="copies" size={19} />
            {busy === "rebuild" ? "Rebuilding…" : "Rebuild episode"}
          </button>
        )}
        {dirty && (
          <button
            className="capture-reset"
            disabled={!!busy}
            onClick={() => {
              setPriority(null);
              setFlags({});
              edit();
            }}
          >
            Discard changes
          </button>
        )}
      </main>
      {current && (
        <ReadingDialog
          sheet
          title={"Capture " + numbers.get(current.takeId)}
          onClose={closePreview}
          footer={
            <button
              className="capture-primary"
              onClick={() => {
                if (!paused) playing.current?.pause();
                else playPreview(current.takeId);
              }}
            >
              <Icon name={paused ? "play" : "pause"} size={17} />
              {paused
                ? previewFailed
                  ? "Retry audio"
                  : "Play excerpt"
                : "Pause excerpt"}
            </button>
          }
        >
          <div className={"capture-detail " + color(current.takeId)}>
            <div className="capture-art" aria-hidden="true" />
            <h3>{episode.title}</h3>
            <CoverageBar
              ranges={current.coveredRanges}
              max={max}
              on={current.enabled}
            />
            {current.coveredRanges.map(([a, b], i) => (
              <div key={i}>
                <p>
                  Starts <strong>{clock(a)}</strong>
                </p>
                <p>
                  Ends <strong>{clock(b)}</strong>
                </p>
              </div>
            ))}
            <p>
              Enabled <strong>{current.enabled ? "Yes" : "No"}</strong>
            </p>

            {snippet && (
              <blockquote>
                <span lang={episode.lang ?? undefined}>{snippet}</span>
                {episode.lang && episode.lang !== "en" && (
                  <>
                    <button
                      className="translation-toggle"
                      onClick={() => showTranslation(!translated)}
                    >
                      {translated ? "Hide translation" : "Show translation"}
                    </button>
                    {translated && (
                      <ReviewLineMeaning line={snippet} lang={episode.lang} />
                    )}
                  </>
                )}
              </blockquote>
            )}
            <details>
              <summary>Recorded {formatDateTime(current.createdAtMs)}</summary>
              <audio
                className="take-audio"
                controls
                preload="none"
                aria-label="Capture audio"
                ref={(el) => {
                  if (el) players.current.set(current.takeId, el);
                  else players.current.delete(current.takeId);
                }}
                src={api.takeAudioUrl(episode.id, current.takeId)}
                onPlay={(e) => {
                  pauseForTakePreview(e.currentTarget);
                  playing.current = e.currentTarget;
                  setPaused(false);
                }}
                onPause={() => setPaused(true)}
                onError={() => {
                  setPreviewFailed(true);
                  setPaused(true);
                }}
              />
            </details>
            {previewFailed && <p role="alert">Preview unavailable.</p>}
          </div>
        </ReadingDialog>
      )}
      {confirm && (
        <ReadingDialog
          sheet
          title="Rebuild episode"
          onClose={() => setConfirm(false)}
          footer={
            <button
              className="capture-primary"
              disabled={!!busy || !available}
              onClick={() => void rebuild()}
            >
              <Icon name="refresh" size={18} /> Rebuild
            </button>
          }
        >
          {summary}
          <div className="capture-detail capture-intervals">
            {sections.map((s) => (
              <p key={s.start}>
                <Icon name="waveform" size={18} />
                <strong>{s.id ? "Capture " + numbers.get(s.id) : "Gap"}</strong>
                {clock(s.start)} – {clock(s.end)}
              </p>
            ))}
            <aside>
              Disabled captures are kept. Rebuilding uses the priority order
              shown above.
            </aside>
          </div>
        </ReadingDialog>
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

function clock(ms: number) {
  return formatDuration(ms).padStart(5, "0");
}
function interval(t: TakeSummary) {
  const first = t.coveredRanges[0];
  if (!first) return "No audio";
  return (
    clock(first[0]) +
    " – " +
    clock(first[1]) +
    (t.coveredRanges.length > 1 ? " +" + (t.coveredRanges.length - 1) : "")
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
