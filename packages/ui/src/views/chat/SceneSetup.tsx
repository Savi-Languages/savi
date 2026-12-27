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
import { navigate } from "../../lib/navigation";
import Icon from "../Icon";
import ReadingDialog from "../ReadingDialog";
import ScenePracticeSection from "../ScenePracticeSection";
import "../../coast/practice.css";

const scenes = [
  ["market", "At the market", "At the market", "Buy two mandarins"],
  ["sea", "By the sea", "Finding the sea", "Ask a local for directions"],
  ["station", "At the station", "At the station", "Buy a ticket to the sea"],
  ["cafe", "At the café", "By the window", "Order tea at the café"],
] as const;
import { api } from "../../lib/instances";
import { toSaviError } from "../../lib/saviError";
import type { SaviError } from "../../lib/saviError";
import FaultNotice from "../FaultNotice";
import type { ChatSessionSummary } from "../../lib/types";

interface Props {
  onRetry?: () => void;
  historyOnly?: boolean;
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
  onRetry,
  historyOnly,
  fault,
  poolFault,
  lang,
  poolSize,
  busy,
  onStart,
  onResume,
  onBack,
}: Props) {
  const [choice, choose] = useState<number | null>(0);
  const [prefs, showPrefs] = useState(false);
  const scene = choice === null ? null : scenes[choice];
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
    <div className="coast-practice scene-setup">
      <button
        type="button"
        className="scene-back"
        aria-label="Back"
        onClick={onBack}
      >
        <Icon name="back" />
      </button>
      <header>
        <h1>{historyOnly ? "Earlier conversations" : "Situation practice"}</h1>
        {!historyOnly && (
          <button
            className="scene-options"
            aria-label="Scene preferences"
            onClick={() => showPrefs(true)}
          >
            <Icon name="sliders" />
          </button>
        )}
      </header>
      {prefs && (
        <ReadingDialog
          page
          title="Scene preferences"
          onClose={() => showPrefs(false)}
        >
          <ScenePracticeSection />
        </ReadingDialog>
      )}
      {historyOnly && fault && <FaultNotice fault={fault} />}
      {!historyOnly && (
        <>
          <div className={"practice-art scene-" + (scene?.[0] ?? "sea")} />
          <h2>{scene?.[2] ?? "Surprise me"}</h2>
          <p>{scene?.[3] ?? "Use words in your review queue"}</p>
          <div role="group" aria-label="Situation" className="scene-choices">
            {scenes.map((option, index) => (
              <button
                aria-pressed={choice === index}
                key={option[0]}
                onClick={() => choose(choice === index ? null : index)}
              >
                {option[1]}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (busy || poolSize === null) return;
              const prompt = [
                scene ? scene[1] + ". " + scene[3] + "." : "",
                request.trim(),
              ]
                .filter(Boolean)
                .join(" ");
              onStart(prompt || null);
            }}
          >
            <label>
              Any requests?
              <textarea
                rows={3}
                value={request}
                onChange={(e) => setRequest(e.target.value)}
                placeholder={
                  scene?.[0] === "market"
                    ? "Ask me about the price…"
                    : "Any special requests?"
                }
              />
            </label>
            {fault !== null && <FaultNotice fault={fault} />}
            {poolFault !== null && <FaultNotice fault={poolFault} />}

            {/* Not before the words are here. A scene begun while the review
            session was still loading was planned from an empty pool, and the
            planner invented English "lemmas" nothing could ever match. */}
            {poolFault && onRetry ? (
              <button
                type="button"
                className="practice-primary"
                onClick={onRetry}
              >
                Retry loading words
              </button>
            ) : (
              <button
                type="submit"
                disabled={busy || poolSize === null}
                className="practice-primary"
              >
                {busy ? (
                  <LoadingLabel>Setting the scene…</LoadingLabel>
                ) : poolSize === null ? (
                  <LoadingLabel>Loading your words…</LoadingLabel>
                ) : (
                  "Begin"
                )}
              </button>
            )}
          </form>
          <p>
            Tap the selected situation again for a surprise.
            {poolSize !== null &&
              poolSize > 0 &&
              " Drawing from " + poolSize + " due words."}
          </p>
        </>
      )}
      {recent === null && !recentError && (
        <LoadingLabel>Loading conversations…</LoadingLabel>
      )}

      {recent !== null && recent.length > 0 && (
        <section className="flex flex-col gap-2">
          {!historyOnly && <h2>Earlier conversations</h2>}
          {/* Scrolls rather than truncating the list. A scene you cannot see
              is a scene you cannot resume, and "the last five" is an arbitrary
              place for a history to stop. */}
          <ul className="scene-log">
            {recent.map((session) => (
              <li key={session.id}>
                <button
                  type="button"
                  onClick={() => onResume(session.id)}
                  disabled={busy}
                  title={whenLabel(session.startedAtMs)}
                >
                  <span
                    className={
                      "practice-art scene-" +
                      sceneArt(session.title + " " + session.goal)
                    }
                  />
                  <span>
                    {session.title}
                    <small>
                      {session.goal} ·{" "}
                      {session.outcome ? "Finished" : "Continue"}
                    </small>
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
      {historyOnly && (
        <button
          className="practice-primary"
          onClick={() => navigate({ page: "review", section: "chat" })}
        >
          ＋ New scene
        </button>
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

export function sceneArt(title: string) {
  if (/station|駅|電車/i.test(title)) return "station";
  if (/market|mandarin|市場|みかん/i.test(title)) return "market";
  if (/sea|海/i.test(title)) return "sea";
  return "cafe";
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
      aria-label={armed ? "Confirm deletion" : "Delete conversation"}
      className={
        "shrink-0 rounded-md border px-2 py-1 text-xs transition-colors " +
        (armed
          ? "border-danger bg-danger/10 text-danger"
          : "border-border text-muted hover:border-danger hover:text-danger")
      }
    >
      {busy ? "…" : armed ? "Delete?" : <Icon name="trash" size={17} />}
    </button>
  );
}
