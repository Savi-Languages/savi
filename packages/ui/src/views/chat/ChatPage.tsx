import LoadingLabel from "../LoadingLabel";
// Situation practice (SV-10) — the route host.
//
// Thin by design: the scene loop is a pure function over injected ports
// (`lib/chat/`), and this only decides which of four screens is showing —
// disclosure, setup, the scene, or the debrief.

import { useEffect, useState } from "react";
import { navigate } from "../../lib/navigation";
import Icon from "../Icon";
import ReadingDialog from "../ReadingDialog";
import ScenePracticeSection from "../ScenePracticeSection";
import { sceneArt } from "./SceneSetup";
import FaultNotice from "../FaultNotice";
import { toSaviError } from "../../lib/saviError";
import { api } from "../../lib/instances";
import { useStickToBottom } from "../../lib/chat/autoscroll";
import { loadChatConsent, useChatConsent } from "../../lib/chat/chatConsent";
import { useChatSettings } from "../../lib/chat/settings";
import { useChatScene } from "../../lib/chat/useChatScene";
import { useEngagementClock } from "../../lib/useEngagementClock";
import { cloudLlm } from "../../lib/chat/llm";
import {
  buildCorrectionPrompt,
  parseCorrection,
} from "../../lib/chat/prompt/correction";
import type { Correction } from "../../lib/chat/prompt/correction";
import type { TargetWord } from "../../lib/chat/types";
import { coverageLabel } from "./chatPresentation";
import ChatComposer from "./ChatComposer";
import ChatDisclosure from "./ChatDisclosure";
import SceneDebrief from "./SceneDebrief";
import SceneSetup from "./SceneSetup";
import SceneTranscript from "./SceneTranscript";
import type { SaviError } from "../../lib/saviError";

/** How many due words the planner gets to choose from.
 *
 *  Far more than one scene can use, so it can pick words that cohere into a
 *  situation rather than forcing a scene to contain both "customs officer" and
 *  "aubergine". ~300 lemma+gloss pairs is 3–4k prompt tokens: comfortably
 *  inside the smallest context in the provider chain, and prompts are not
 *  what `maxTokens` caps. */
const POOL_SIZE = 300;

function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

export default function ChatPage({
  historyOnly,
  lang,
  onBack,
}: {
  historyOnly?: boolean;
  lang: string;
  onBack(): void;
}) {
  const [prefs, showPrefs] = useState(false);
  const consent = useChatConsent();
  const { settings, nativeLanguage } = useChatSettings(api);
  const [pool, setPool] = useState<TargetWord[] | null>(null);
  const [attempt, retryPool] = useState(0);
  const [poolError, setPoolError] = useState<SaviError | null>(null);
  const [correction, setCorrection] = useState<Correction | null>(null);
  const [correctionFault, setCorrectionFault] = useState<SaviError | null>(
    null,
  );
  const [sttAvailable, setSttAvailable] = useState(true);
  /** The debrief REPLACES the transcript, so it is not something to be
   *  dropped into: the last exchange is often still being read when the scene
   *  resolves. The scene ending offers it; the learner opens it. */
  const [showDebrief, setShowDebrief] = useState(false);

  const langNames = {
    targetLangName: languageName(lang),
    narrationLangName: settings.narrationInTarget
      ? languageName(lang)
      : languageName(nativeLanguage),
    glossLang: nativeLanguage,
  };

  const chat = useChatScene(settings, langNames);
  // Scene time is engaged time, of its own kind (`chat`): savi-core, the
  // stats page and the palette all had the sixth kind, and nothing ever sent
  // one. Armed only while a scene is open and unfinished — an empty language
  // disarms the clock — and counted on interaction recency, like the
  // reviewer, since a scene has no media to be "playing".
  useEngagementClock({
    kind: "chat",
    backgroundKind: null,
    lang: chat.scene && !chat.ending ? chat.scene.lang : "",
    source: chat.scene ? `chat:${chat.scene.id}` : undefined,
    playing: () => false,
  });
  // Follows the newest beat, but only for a reader who is already at the
  // bottom — see autoscroll.ts. `busy` is in the signal because the thinking
  // indicator is content too, and a turn that pushes it off-screen looks like
  // nothing happened.
  const scroller = useStickToBottom<HTMLDivElement>(
    `${chat.beats.length}:${chat.busy}`,
  );

  useEffect(() => {
    void loadChatConsent(api);
  }, []);

  // A new scene, or one that was extended, is not over any more.
  useEffect(() => {
    if (chat.ending === null) setShowDebrief(false);
  }, [chat.ending]);

  // Warm the projection while the learner reads the setup screen, so the first
  // gloss of the first beat never absorbs a cold fold.
  useEffect(() => {
    if (consent.status !== "accepted" || !lang) return;
    void api.warmWords(lang).catch(() => {});
  }, [consent.status, lang]);

  useEffect(() => {
    if (consent.status !== "accepted" || !lang) return;
    let alive = true;
    setPoolError(null);
    setPool(null);
    // Both directions: the planner wants to know which words the learner needs
    // to UNDERSTAND and which to be pushed to SAY.
    Promise.all([
      api.getReviewSession(lang, POOL_SIZE, "production"),
      api.getReviewSession(lang, POOL_SIZE, "comprehension"),
    ])
      .then(([production, comprehension]) => {
        if (!alive) return;
        const seen = new Set<string>();
        const words: TargetWord[] = [];
        for (const [session, direction] of [
          [production, "production"],
          [comprehension, "comprehension"],
        ] as const) {
          for (const card of session.cards) {
            if (seen.has(card.lemma)) continue;
            seen.add(card.lemma);
            words.push({
              lemma: card.lemma,
              gloss: card.senses[0]?.gloss ?? "",
              direction,
            });
          }
        }
        setPool(words);
      })
      .catch(
        (e) =>
          alive &&
          setPoolError(
            toSaviError(e, {
              component: "chat.pool",
              code: "words_unloadable",
            }),
          ),
      );
    return () => {
      alive = false;
    };
  }, [consent.status, lang, attempt]);

  if (consent.status === "unknown") {
    return (
      <div className="p-6 text-sm text-muted">
        <LoadingLabel>Loading…</LoadingLabel>
      </div>
    );
  }
  if (consent.status === "needed") {
    return (
      <ChatDisclosure
        onAccepted={() => void loadChatConsent(api)}
        onBack={onBack}
      />
    );
  }

  const askHow = (intent: string) => {
    if (!chat.scene || intent === "") return;
    setCorrection(null);
    setCorrectionFault(null);
    cloudLlm(api, settings.model)
      .complete(
        buildCorrectionPrompt({
          intent,
          transcript: chat.scene.transcript,
          targetLangName: langNames.targetLangName,
          narrationLangName: langNames.narrationLangName,
        }),
      )
      .then((reply) => setCorrection(parseCorrection(reply.text)))
      // Asked a question and got silence. The learner pressed a button and
      // nothing came back, which is the one case where saying nothing is
      // worse than saying "the provider is out of credit".
      .catch((e) =>
        setCorrectionFault(
          toSaviError(e, {
            component: "chat.correction",
            code: "correction_failed",
          }),
        ),
      );
  };

  const plannerInput = {
    targetLangName: langNames.targetLangName,
    narrationLangName: langNames.narrationLangName,
    pool: pool ?? [],
  };

  if (!chat.scene) {
    return (
      <SceneSetup
        historyOnly={historyOnly}
        lang={lang}
        poolSize={pool?.length ?? null}
        busy={chat.busy}
        fault={chat.error}
        poolFault={poolError}
        onRetry={() => retryPool((n) => n + 1)}
        onBack={onBack}
        onStart={(request) =>
          void chat.start({ ...plannerInput, request }, lang)
        }
        onResume={(id) => void chat.resume(id)}
      />
    );
  }

  return (
    <div className="coast-practice scene-room">
      {showDebrief && chat.ending ? (
        <button
          className="scene-back"
          aria-label="Back to conversation"
          onClick={() => setShowDebrief(false)}
        >
          <Icon name="back" />
        </button>
      ) : (
        <>
          {" "}
          <header>
            <button
              aria-label="Back"
              onClick={() => {
                chat.reset();
                onBack();
              }}
            >
              <Icon name="back" />
            </button>
            <strong>{chat.scene.brief.title}</strong>
            <button
              aria-label="Scene preferences"
              onClick={() => showPrefs(true)}
            >
              <Icon name="sliders" />
            </button>
          </header>
          {prefs && (
            <ReadingDialog
              page
              title="Scene preferences"
              onClose={() => showPrefs(false)}
            >
              <ScenePracticeSection />
              <p>{coverageLabel(chat.scene)}</p>
            </ReadingDialog>
          )}
          <div className="scene-goal">
            <span
              className={
                "practice-art scene-" +
                sceneArt(chat.scene.brief.title + " " + chat.scene.brief.goal)
              }
            />
            <strong>{chat.scene.brief.goal}</strong>
            {!chat.ending && (
              <button onClick={chat.finish} disabled={chat.busy}>
                End scene
              </button>
            )}
          </div>
        </>
      )}
      {chat.ending && showDebrief ? (
        <SceneDebrief
          scene={chat.scene}
          ending={chat.ending}
          targetLangName={langNames.targetLangName}
          narrationLangName={langNames.narrationLangName}
          model={settings.model}
          busy={chat.busy}
          onKeepGoing={() => void chat.keepGoing(plannerInput)}
          onNewScene={() => {
            chat.reset();
            if (historyOnly) navigate({ page: "review", section: "chat" });
          }}
        />
      ) : (
        <>
          <div ref={scroller} className="flex-1 overflow-y-auto">
            <p>{chat.scene.brief.setting}</p>
            <SceneTranscript
              scene={chat.scene}
              beats={chat.beats}
              glossed={chat.glossed}
              hideSpeech={!settings.npcTextWithAudio}
              autoGloss={settings.thresholds.autoGloss}
              onReplay={chat.say}
              onReveal={(line, word) => chat.lookUp(line, word)}
            />
            {chat.busy && <p className="mt-3 px-1 text-sm text-muted">…</p>}
          </div>

          {correction && (
            <div
              className={
                "rounded-card border border-accent/40 bg-accent-dim px-3 " +
                "py-2 " +
                "text-sm"
              }
            >
              <p className="text-text">{correction.say}</p>
              {correction.why !== "" && (
                <p className="mt-0.5 text-xs text-muted">{correction.why}</p>
              )}
              <button
                type="button"
                onClick={() => setCorrection(null)}
                className="mt-1 text-xs text-muted hover:text-accent"
              >
                dismiss
              </button>
            </div>
          )}

          {correctionFault !== null && <FaultNotice fault={correctionFault} />}

          {chat.error !== null && <FaultNotice fault={chat.error} />}

          {chat.saveError !== null && (
            // Quiet, not alarming: the scene is fine, it is the STORING that
            // is not. Silence here is what let an empty history read as "you
            // have no earlier scenes".
            <FaultNotice fault={chat.saveError} tone="muted" />
          )}

          {chat.ending !== null ? (
            <div
              className={
                "flex flex-wrap items-center gap-3 border-t border-border " +
                "bg-bg pt-3"
              }
            >
              <p className="text-sm text-text">
                {chat.ending.outcome === "succeeded"
                  ? "You got what you came for."
                  : chat.ending.outcome === "failed"
                    ? "That one didn't work out."
                    : "The scene is over."}
              </p>
              <button
                type="button"
                onClick={() => setShowDebrief(true)}
                className={
                  "min-h-11 rounded-[10px] bg-accent px-4 text-[15px] " +
                  "font-medium text-accent-ink transition-opacity " +
                  "hover:opacity-90"
                }
              >
                See how it went
              </button>
              {/* The same two the debrief offers. Reading the feedback is not
                  a toll you pay to start another scene. */}
              <button
                type="button"
                onClick={() => void chat.keepGoing(plannerInput)}
                disabled={chat.busy}
                className={
                  "min-h-11 rounded-[10px] border border-border px-3 " +
                  "text-[15px] text-text transition-colors " +
                  "hover:border-accent hover:text-accent disabled:opacity-50"
                }
              >
                Keep going
              </button>
              <button
                type="button"
                onClick={() => {
                  chat.reset();
                  if (historyOnly)
                    navigate({ page: "review", section: "chat" });
                }}
                className={
                  "min-h-11 rounded-[10px] border border-border px-3 " +
                  "text-[15px] text-muted transition-colors " +
                  "hover:border-accent hover:text-accent"
                }
              >
                New scene
              </button>
              <span className="w-full text-xs text-muted">
                Take your time — the transcript stays.
              </span>
            </div>
          ) : (
            <>
              <ChatComposer
                voiceSheet
                lang={lang}
                busy={chat.busy}
                sttAvailable={sttAvailable}
                speakByDefault={settings.speakByDefault}
                onAct={(act) => {
                  setCorrection(null);
                  // The pool goes in so the loop can re-plan by itself when the
                  // goal resolves before the scene has finished its words.
                  void chat.act(act, plannerInput);
                }}
                onAskHow={askHow}
                onSttUnavailable={() => setSttAvailable(false)}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}
