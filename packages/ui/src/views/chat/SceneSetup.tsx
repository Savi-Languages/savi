import LoadingLabel from "../LoadingLabel";
// Before a scene: pick what it's about, or don't.
//
// "Don't" is the default and the recommended path — the whole point is that
// the scene is built from what you owe review on, and choosing a topic
// yourself narrows the vocabulary the planner can reach for. But autonomy is
// one of the three SDT levers the roadmap is explicit about, so the box is
// there for the day you want a pharmacy.
//
// It is a free request to the planner, not a place: "something to do with
// flying" and "a scene that goes well" are both things it can act on, and
// asking only for a location taught people the box was narrower than it is.

import { useEffect, useState } from "react";
import PageHeader from "../PageHeader";
import { api } from "../../lib/instances";
import { toSaviError } from "../../lib/saviError";
import type { SaviError } from "../../lib/saviError";
import FaultNotice from "../FaultNotice";
import type { ChatSessionSummary } from "../../lib/types";

interface Props {
  lang: string;
  poolSize: number | null;
  busy: boolean;
  /** Why the last attempt to start a scene failed. */
  fault: SaviError | null;
  /**
   * A plain message with no fault behind it — the word pool failing to load.
   */
  /** The word pool failing to load — the scene cannot start without it. */
  poolFault: SaviError | null;
  onStart(request: string | null): void;
  onResume(id: string): void;
  onBack(): void;
}

export default function SceneSetup({
  fault,
  poolFault,
  lang,
  poolSize,
  busy,
  onStart,
  onResume,
  onBack,
}: Props) {
  const [request, setRequest] = useState("");
  const [recent, setRecent] = useState<ChatSessionSummary[] | null>(null);
  const [recentError, setRecentError] = useState<SaviError | null>(null);

  // A list that could not be read is NOT an empty list. Collapsing the two
  // was how a broken store came to state, in the app's own voice, that the
  // learner had never played a scene.
  useEffect(() => {
    let alive = true;
    api
      .listChatSessions(lang)
      .then((res) => {
        if (!alive) return;
        setRecent(res.sessions);
        setRecentError(null);
      })
      .catch((e) => {
        if (!alive) return;
        setRecent([]);
        setRecentError(
          toSaviError(e, { component: "ui.sceneSetup", code: "save_failed" }),
        );
      });
    return () => {
      alive = false;
    };
  }, [lang]);

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 p-4 md:p-6">
      <PageHeader
        title="Situation practice"
        subtitle="A scene built from the words you owe review on"
        onBack={onBack}
      />

      <section
        className={
          "flex flex-col gap-3 rounded-card border border-border bg-surface p-4"
        }
      >
        <p className="text-sm text-muted">
          You'll be dropped into a situation you might encounter in real life.
          Imagine your self in the situation and take actions.
        </p>
        {poolSize !== null && (
          <p className="text-sm text-muted">
            {poolSize > 0
              ? `Drawing from ${poolSize} words that are due.`
              : "Nothing is due right now. The scene will use whatever it can."}
          </p>
        )}
      </section>

      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onStart(request.trim() === "" ? null : request.trim());
        }}
      >
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-muted">Any special requests? (optional)</span>
          <input
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            placeholder={
              "at a pharmacy / something to do with flying / a scene that " +
              "goes well…"
            }
            className={
              "min-h-11 rounded-md border border-border bg-surface px-3 " +
              "text-[15px] text-text placeholder:text-muted"
            }
          />
        </label>

        {fault !== null && <FaultNotice fault={fault} />}
        {poolFault !== null && <FaultNotice fault={poolFault} />}

        {/* Not before the words are here. A scene begun while the review
            session was still loading was planned from an empty pool, and the
            planner invented English "lemmas" nothing could ever match. */}
        <button
          type="submit"
          disabled={busy || poolSize === null}
          className={
            "min-h-11 self-start rounded-[10px] bg-accent px-4 text-[15px] " +
            "font-medium text-accent-ink transition-opacity hover:opacity-90 " +
            "disabled:opacity-50"
          }
        >
          {busy ? (
            <LoadingLabel>Setting the scene…</LoadingLabel>
          ) : poolSize === null ? (
            <LoadingLabel>Loading your words…</LoadingLabel>
          ) : (
            "Begin"
          )}
        </button>
      </form>

      {recent !== null && recent.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-medium text-text">
            Earlier scenes
            <span className="ml-2 font-normal text-muted">
              {recent.length} · unfinished ones pick up where you left off
            </span>
          </h2>
          {/* Scrolls rather than truncating the list. A scene you cannot see
              is a scene you cannot resume, and "the last five" is an arbitrary
              place for a history to stop. */}
          <ul className="flex max-h-80 flex-col gap-1.5 overflow-y-auto">
            {recent.map((session) => (
              <li key={session.id} className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onResume(session.id)}
                  disabled={busy}
                  className={
                    "flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 " +
                    "rounded-card border border-border bg-surface px-3 py-2 " +
                    "text-left text-sm transition-colors hover:border-accent " +
                    "disabled:opacity-50"
                  }
                >
                  <span className="truncate text-text">{session.title}</span>
                  <span className="shrink-0 text-xs text-muted">
                    {whenLabel(session.startedAtMs)}
                  </span>
                  <span
                    className={
                      "ml-auto shrink-0 text-xs tabular-nums text-muted"
                    }
                  >
                    {session.coveredLemmas.length}{" "}
                    {session.coveredLemmas.length === 1 ? "word" : "words"}
                    {" · "}
                    {session.outcome ?? "unfinished"}
                  </span>
                </button>
                <DeleteSceneButton
                  id={session.id}
                  onDeleted={() =>
                    setRecent(
                      (prev) =>
                        prev?.filter((s) => s.id !== session.id) ?? null,
                    )
                  }
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      {recentError !== null && <FaultNotice fault={recentError} tone="muted" />}
      {recentError === null && recent !== null && recent.length === 0 && (
        <p className="text-sm text-muted">
          No earlier scenes yet — finished and abandoned ones both show up here,
          and you can pick any of them up again.
        </p>
      )}
    </div>
  );
}

/** When a scene was started, in the shortest form that is still unambiguous.
 *
 *  Locale-formatted rather than a hand-rolled "3d ago": the list is short and
 *  a date is what makes two scenes with the same title tellable apart. */
function whenLabel(startedAtMs: number): string {
  if (!Number.isFinite(startedAtMs) || startedAtMs <= 0) return "";
  const then = new Date(startedAtMs);
  const days = (Date.now() - startedAtMs) / 86_400_000;
  return days < 1
    ? then.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : then.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Two-click delete, the house idiom — no modals. */
function DeleteSceneButton({
  id,
  onDeleted,
}: {
  id: string;
  onDeleted(): void;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(t);
  }, [armed]);

  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        if (!armed) {
          setArmed(true);
          return;
        }
        setBusy(true);
        api
          .deleteChatSession(id)
          .then(onDeleted)
          .catch(() => setBusy(false));
      }}
      title="Delete this scene and its transcript"
      className={
        "shrink-0 rounded-md border px-2 py-1 text-xs transition-colors " +
        (armed
          ? "border-danger bg-danger/10 text-danger"
          : "border-border text-muted hover:border-danger hover:text-danger")
      }
    >
      {busy ? "…" : armed ? "really?" : "remove"}
    </button>
  );
}
