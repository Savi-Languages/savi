import ReviewDetailsSheet from "../ReviewDetailsSheet";
import CoastPage from "../CoastPage";
import OfflineKanjiDetails from "../OfflineKanjiDetails";
import { Glyph } from "../../coast/studio/Glyph";
import { Answer } from "../studio/Answer";
import { frontAudioEnabled, type CardDisplay } from "../../lib/reviewCard";
import { visibleGrades } from "../../lib/gradeDisplay";
import CardPreferences from "../CardPreferences";
import ReviewCardDetails from "../ReviewCardDetails";
import ReviewSentence from "../ReviewSentence";
import { useReviewReading } from "./useReviewReading";
import ReviewLineMeaning from "../ReviewLineMeaning";
import { useState } from "react";
import { reviewForecast } from "../../lib/reviewForecast";
import {
  currentCard,
  currentSenses,
  focusedSenseIndex,
  type SessionState,
} from "../../lib/reviewSession";
import type { ResolvedLine } from "../../lib/encounterLine";
import { EncounterLine, ReplayButton } from "./EncounterLine";
import { useCardStudyDetails } from "./useCardStudyDetails";
import { SaveReviewSet } from "./OfflineReviewSet";
import type { Presented } from "./reviewSession";

/**
 * A clip failure as a stable CODE, never its message.
 *
 * The message can carry an episode id, a URL, or a vendor's wording — none of
 * which may leave the device, and none of which aggregates. These four cover
 * every way the path has actually failed, and the split is the diagnosis:
 * `transport` is a wiring bug (the daemon serves no CORS headers, so the
 * webview's own fetch is rejected), `no_index` is a property of the file,
 * `decode` is MSE dropping frames, `timeout` is a stall. Told apart, the CORS
 * bug would have been one query on day one instead of four rounds of guessing.
 */
export function clipFailureReason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/not fragmented|not placeable/i.test(text)) return "no_index";
  if (/empty buffer/i.test(text)) return "decode";
  if (/changed since it was indexed/i.test(text)) return "stale_index";
  if (/timed out/i.test(text)) return "timeout";
  // A CORS rejection surfaces as a bare TypeError ("Load failed" in WebKit,
  // "Failed to fetch" in Chromium) — no status, no detail.
  if (/load failed|failed to fetch|access control|networkerror/i.test(text))
    return "transport";
  if (/episode audio \d+/i.test(text)) return "http_error";
  return "other";
}

export function audioCacheKey({ episode }: ResolvedLine): string {
  return JSON.stringify([
    episode.source,
    episode.id,
    episode.captureId,
    episode.drive?.audioFileId,
    episode.drive?.audioRevision,
  ]);
}

export const MAX_CONTEXT_ATTEMPTS = 3;
export const emptyLines: ReadonlyMap<string, ResolvedLine> = new Map();

export function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

export function CardStage({
  checkOwner,
  display,
  updateDisplay,
  onExit,
  resolving,
  session,
  lang,
  presented,
  onPlayWord,
  onPlayLine,
  loadingLine,
  failedLine,
  estimates,
  forecasts,
  recordedAudio,
  canSpeak,
  onFlip,
  onRate,
  onUndo,
}: {
  checkOwner?: () => void;
  display: CardDisplay;
  updateDisplay(next: CardDisplay): void;
  onExit(): void;
  resolving: boolean;
  session: SessionState;
  lang: string;
  /** The rotation entry this view of the card shows, and its pre-resolved
   *  line — as one value, so the highlighted surface always belongs to the
   *  sentence printed beside it. */
  presented: Presented;
  /**
   * Speak + record. Playing is an encounter, so it must not be done locally.
   */
  onPlayWord(text: string): void;
  onPlayLine(line: ResolvedLine, focusSurface?: string): void;
  /** Which line's real audio is currently being fetched, if any. */
  loadingLine: string | null;
  failedLine: string | null;
  estimates: boolean;
  forecasts?: ReturnType<typeof reviewForecast>;
  recordedAudio: boolean;
  canSpeak: boolean;
  onFlip(): void;
  onRate(rating: number): void;
  onUndo(): void;
}) {
  const card = currentCard(session);
  // The TARGET-language side: visible immediately in comprehension, only after
  // the flip in production (speaking it early would give the answer away).
  const targetVisible =
    card !== null && (card.direction === "comprehension" || session.flipped);
  const [panel, setPanel] = useState("");
  const { item, detail } = useCardStudyDetails(
    card,
    session.flipped && !session.offline,
    lang,
    presented.line,
    display,
  );
  const { selection, select } = useReviewReading(
    lang,
    session.flipped,
    String(session.pos),
    card?.lemma ?? "",
    presented.line?.text ?? "",
  );
  if (!card) return null;
  const comprehension = card.direction === "comprehension";
  const canPlay = session.flipped || frontAudioEnabled();
  const replay = canPlay && canSpeak && !resolving && !presented.line && (
    <ReplayButton
      onPlay={() => onPlayWord(card.lemma)}
      label={`Play ${card.lemma} again`}
    />
  );
  // Production hides it until the flip: the line CONTAINS the word, so showing
  // it on a "what's the Spanish for X?" front hands over the answer.
  const { context: shown, line } = presented;
  const context =
    line && (comprehension || session.flipped) ? (
      <EncounterLine
        lang={lang}
        line={line.text}
        surface={shown?.surface ?? ""}
        offset={selection?.offset}
        playable={canPlay && (recordedAudio || canSpeak)}
        onPlay={() => onPlayLine(line, shown?.surface)}
        loading={loadingLine === line.text}
        failed={failedLine === line.text}
      />
    ) : null;

  const focus = focusedSenseIndex(session);
  const multi = currentSenses(session).length > 1;
  const grades = visibleGrades();
  const rich = detail.term === card.lemma ? detail : null;
  const reading = selection === undefined ? rich?.reading : selection?.reading;
  const definition =
    display.meaning &&
    rich?.definition &&
    rich.definition !== card.senses[focus]?.gloss
      ? rich.definition
      : "";
  return (
    <section className="review-stage live-session">
      <CoastPage
        page="answer"
        onCommand={(cmd) => {
          if (cmd === "leaveReview") onExit();
          if (cmd === "undoRating") onUndo();
          if (cmd === "go:cardDetails") setPanel("details");
          if (cmd === "go:cardSettings") setPanel("settings");
          if (cmd === "clip:w17" && canSpeak) onPlayWord(card.lemma);
        }}
      >
        <Answer
          lang={lang}
          canUndo={!!session.past.length}
          canPlay={canSpeak && !resolving}
          data={{
            card: {
              position:
                "Card " + (session.pos + 1) + " of " + session.queue.length,
              progress: (100 * session.pos) / session.queue.length,
              term: card.lemma,
              reading: display.reading ? (reading ?? "") : "",
              meaning: card.senses[focus]?.gloss ?? "",
              sense: multi
                ? "Rate meaning " +
                  (session.slot + 1) +
                  " of " +
                  currentSenses(session).length
                : definition,
              on: "",
              kun: "",
              hint: "",
              again: "",
              good: "",
            },
          }}
          front={
            session.flipped ? undefined : (
              <div className="questionBody moveTarget">
                <div className="questionFace">
                  <span className="eyebrow">
                    {comprehension
                      ? "What does this mean?"
                      : lang === "ja"
                        ? "What’s the Japanese word?"
                        : "What’s the word?"}
                  </span>
                  {targetVisible ? (
                    <div className="answerTerm">
                      <h1 lang={lang}>
                        <button type="button" onClick={onFlip}>
                          {card.lemma}
                        </button>
                      </h1>
                    </div>
                  ) : (
                    card.senses.map((s) => (
                      <h2 className="gloss" key={s.senseKey}>
                        {s.gloss}
                      </h2>
                    ))
                  )}
                  {targetVisible &&
                    canPlay &&
                    !resolving &&
                    (canSpeak || (line && recordedAudio)) && (
                      <div className="flex mid listenPair">
                        {canSpeak && (
                          <button
                            type="button"
                            className="btn secondary sm pill"
                            aria-label={`Play ${card.lemma} again`}
                            onClick={() => onPlayWord(card.lemma)}
                          >
                            <Glyph name="Speaker" />
                            Word
                          </button>
                        )}
                        {line && (recordedAudio || canSpeak) && (
                          <button
                            type="button"
                            className="btn soft sm pill"
                            aria-label={
                              failedLine === line.text
                                ? "Retry line audio"
                                : "Play this line (o)"
                            }
                            aria-busy={loadingLine === line.text}
                            disabled={loadingLine === line.text}
                            onClick={() => onPlayLine(line, shown?.surface)}
                          >
                            <Glyph name="Play" />
                            {loadingLine === line.text
                              ? "Loading…"
                              : failedLine === line.text
                                ? "Retry"
                                : "Line"}
                          </button>
                        )}
                      </div>
                    )}
                  {targetVisible && line && (
                    <EncounterLine
                      lang={lang}
                      line={line.text}
                      surface={shown?.surface ?? ""}
                      playable={false}
                      onPlay={() => onPlayLine(line, shown?.surface)}
                      failed={failedLine === line.text}
                    />
                  )}
                </div>
              </div>
            )
          }
          extra={
            <>
              {session.flipped && select && line?.text.trim() && (
                <ReviewSentence
                  key={JSON.stringify([
                    session.pos,
                    line.episode.id,
                    line.startMs,
                    line.text,
                  ])}
                  text={line.text}
                  lang={lang}
                  onOccurrence={select}
                />
              )}
              {estimates &&
                card.senses.map((sense, index) => (
                  <p key={sense.senseKey} className="hint">
                    Estimated recall{" "}
                    {Math.round(
                      ((index === 0
                        ? forecasts?.prediction(card)
                        : undefined) ?? sense.retrievability) * 100,
                    )}
                    %
                  </p>
                ))}
              {lang === "ja" && display.kanji ? (
                <OfflineKanjiDetails
                  term={card.lemma}
                  coast
                  mnemonics
                  hint={rich?.hint}
                />
              ) : null}
            </>
          }
          grades={
            session.flipped ? (
              <div
                className="rateKeys coast-grades"
                aria-label="Did you remember?"
              >
                {grades.map((g) => (
                  <button
                    key={g.rating}
                    className={"rateKey rating" + g.rating}
                    data-grade={g.rating}
                    aria-keyshortcuts={g.key}
                    onClick={() => onRate(g.rating)}
                  >
                    <strong>
                      {grades.length === 2
                        ? g.rating === 1
                          ? "Forgot"
                          : "Remembered"
                        : g.label}
                    </strong>
                    {grades.length === 2 && (
                      <small aria-hidden="true">
                        {g.rating === 1 ? "This session" : "Future review"}
                      </small>
                    )}
                  </button>
                ))}
              </div>
            ) : (
              <button className="btn primary block" onClick={onFlip}>
                Show answer
              </button>
            )
          }
        />
      </CoastPage>
      {panel === "settings" && (
        <CardPreferences
          close={() => setPanel("")}
          value={display}
          onChange={updateDisplay}
        >
          {checkOwner && (
            <SaveReviewSet
              lang={lang}
              session={session}
              checkOwner={checkOwner}
              exit={onExit}
            />
          )}
        </CardPreferences>
      )}
      {session.flipped && (
        <ReviewDetailsSheet
          key={JSON.stringify([
            lang,
            card.lemma,
            focus,
            line?.episode.id,
            line?.startMs,
            line?.text,
          ])}
          open={panel === "details"}
          close={() => setPanel("")}
          display={display}
          onDisplayChange={updateDisplay}
          lang={lang}
          word={card.lemma}
          surface={shown?.surface}
          context={Array.from(line?.context?.join("\n") ?? "")
            .slice(0, 6000)
            .join("")}
          reading={reading}
          offset={selection?.offset}
          source={line?.episode.title ?? ""}
          sentence={line?.text ?? ""}
          meaning={
            card.senses[focusedSenseIndex(session)]?.gloss ??
            card.senses[0]?.gloss ??
            ""
          }
        >
          <div className="review-card coast-card-content">
            {targetVisible && (
              <>
                <div className="review-front-word">
                  <h2 lang={lang}>{card.lemma}</h2>
                  {replay}
                </div>
                {context}
              </>
            )}
            {(session.flipped || !comprehension) && (
              <ul aria-label="Meanings" className="review-senses">
                {card.senses.map((sense, index) => {
                  const active =
                    session.flipped && index === focusedSenseIndex(session);
                  return (
                    <li
                      key={sense.senseKey}
                      className="review-sense"
                      aria-current={active ? "step" : undefined}
                    >
                      <span>{sense.gloss}</span>
                      {session.flipped && sense.generated && (
                        <small className="review-generic-badge">
                          General definition
                        </small>
                      )}
                      {session.flipped && estimates && (
                        <small className="review-estimate">
                          Estimated recall{" "}
                          {Math.round(
                            ((index === 0
                              ? forecasts?.prediction(card)
                              : undefined) ?? sense.retrievability) * 100,
                          )}
                          %
                        </small>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {session.flipped && line && (
              <ReviewLineMeaning
                key={line.text}
                line={line.text}
                lang={lang}
                context={line.context}
              />
            )}
            {item && (
              <ReviewCardDetails
                insideSheet
                occurrence={selection}
                display={{ ...display, screenshot: false }}
                item={item}
              />
            )}
          </div>
        </ReviewDetailsSheet>
      )}
    </section>
  );
}
