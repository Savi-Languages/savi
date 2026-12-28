import KanjiCard from "./KanjiCard";
import Icon from "./Icon";
import ReviewDetailsSheet from "./ReviewDetailsSheet";
import SubtitleContext from "./SubtitleContext";
import { speak } from "../lib/speech";
import type { ReadingStudyCache } from "../lib/readingStudyCache";
import CardPreferences from "./CardPreferences";
import LoadingLabel from "./LoadingLabel";
import ReviewPromptEditor from "./ReviewPromptEditor";
import { matchesLanguage } from "../lib/languageTag";
import OfflineKanjiDetails from "./OfflineKanjiDetails";
import {
  loadWordExamples,
  needsPassageExplanation,
  type WordExamples,
} from "../lib/wordExamples";
import ReviewLoadingIndicator from "./ReviewLoadingIndicator";
import {
  createElement,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  cardSections,
  loadReviewCard,
  MissingCloudCardRoute,
  splitCardSections,
  type CardDisplay,
  type CardSection,
  type RichReviewCard,
} from "../lib/reviewCard";
import { watchReviewRequest, type WatchReviewItem } from "../lib/watchReview";
const styles: Record<string, string> = {
  reading: "text-lg text-study",
  pitch: "text-sm text-text",
  section: "space-y-3",
  "section-title": "hidden",
  "kanji-block": "rounded-lg bg-surface-2 p-3 space-y-2 mb-3",
  "kanji-char": "text-2xl font-semibold mr-3",
  "kanji-meaning": "font-medium",
  "kanji-reading-row": "flex gap-2",
  "kanji-reading-chips": "flex flex-wrap gap-2",
  "kanji-story": "text-sm leading-relaxed",
  "kanji-story-src": "font-semibold mr-2",
  "kanji-comp": "text-sm text-text",
  "kanji-examples": "text-sm text-text",
  example: "rounded-lg bg-surface-2 p-3 space-y-1",
  "example-jp": "text-lg",
  "example-reading": "text-sm text-text",
  "example-en": "text-sm",
  related: "mb-2",
  "related-word": "text-study",
  furigana: "text-xl leading-loose",
  "furigana-target": "text-study",
  "ctx-label": "block font-medium mb-1",
  "ctx-block": "mt-3",
  "ctx-translation": "italic text-muted",
  metaphor: "text-muted",
  pos: "block text-sm text-muted",
  gloss: "block",
};
/**
 * Render only inert semantic markup. Anki HTML never runs scripts, styles, URLs
 * or handlers.
 */
export function safeCardNode(
  node: Node,
  media: Record<string, string>,
  key: number,
): ReactNode {
  if (node.nodeType === 3)
    return node.textContent?.replace(/\[sound:[^\]]*\]/g, "");
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (
    [
      "script",
      "style",
      "iframe",
      "object",
      "embed",
      "form",
      "input",
      "button",
      "svg",
      "link",
      "meta",
    ].includes(tag)
  )
    return null;
  if (el.classList.contains("kanji-block")) {
    const glyph = el.querySelector(".kanji-char")?.textContent?.trim();
    if (glyph && /^\p{Script=Han}$/u.test(glyph)) {
      const field = (name: string) =>
        el.querySelector(name)?.textContent?.trim();
      const readings = (label: string) =>
        Array.from(el.querySelectorAll(".kanji-reading-row"))
          .filter(
            (row) =>
              row.querySelector(".kanji-reading-label")?.textContent?.trim() ===
              label,
          )
          .flatMap((row) =>
            Array.from(
              row.querySelectorAll(".kanji-reading-chip"),
              (node) => node.textContent?.trim() || "",
            ).filter(Boolean),
          );
      const story = Array.from(el.querySelectorAll(".kanji-story")).find(
        (node) =>
          node.querySelector(".kanji-story-src")?.textContent?.trim() === "RTK",
      );
      return (
        <KanjiCard
          key={key}
          kanji={glyph}
          keyword={field(".kanji-meaning")}
          on={readings("音")}
          kun={readings("訓")}
          components={field(".kanji-comp")
            ?.replace(/^構成[:：]\s*/, "")
            .split(/[,;]\s*/)}
          examples={field(".kanji-examples")?.replace(/^例[：:\s]+/, "")}
          communityStory={story?.textContent?.trim().replace(/^RTK\s*/, "")}
        />
      );
    }
  }
  // Legacy Anki cards may contain both personal and community mnemonics.
  // Only render explicitly sourced RTK stories; do not guess unlabelled ones.
  if (
    el.classList.contains("kanji-story") &&
    el.querySelector(".kanji-story-src")?.textContent?.trim() !== "RTK"
  )
    return null;
  if (tag === "img") {
    const src = media[el.getAttribute("src") ?? ""];
    return src &&
      /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(src) ? (
      <img
        key={key}
        src={src}
        alt="Captured scene from your Anki card"
        className="max-h-72 max-w-full rounded-xl object-contain"
      />
    ) : null;
  }
  const children = Array.from(el.childNodes).map((child, i) =>
    safeCardNode(child, media, i),
  );
  if (
    ![
      "div",
      "span",
      "p",
      "b",
      "strong",
      "em",
      "i",
      "ruby",
      "rt",
      "rp",
      "br",
      "hr",
      "ul",
      "ol",
      "li",
    ].includes(tag)
  )
    return children;
  return createElement(
    tag,
    {
      key,
      className:
        Array.from(el.classList)
          .map((c) => styles[c] ?? "")
          .join(" ") || undefined,
    },
    ...children,
  );
}
export function CardDisplayOptions({
  value,
  onChange,
}: {
  value: CardDisplay;
  onChange: (v: CardDisplay) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="coast-sheet-row episode-display-open"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Icon name="sliders" size={20} />
        <span>Card display</span>
      </button>
      {open && (
        <CardPreferences
          episode
          value={value}
          onChange={onChange}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}
export default function ReviewCardDetails({
  item,
  display,
  kanjiFirst = false,
  episodeCard = false,
  insideSheet = false,
  onDisplayChange,
  onStudyNotes,
  studyCache,
  studyContext = "",
}: {
  item: WatchReviewItem;
  display: CardDisplay;
  kanjiFirst?: boolean;
  episodeCard?: boolean;
  insideSheet?: boolean;
  onDisplayChange?: (value: CardDisplay) => void;
  onStudyNotes?: (text: string) => void;
  studyCache?: ReadingStudyCache;
  studyContext?: string;
}) {
  const [detailId, showDetail] = useState<string | null>(null);
  const [screenshot, setScreenshot] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setScreenshot(null);
    if (display.screenshot)
      void watchReviewRequest<{ dataUrl?: string }>(
        `/${encodeURIComponent(item.id)}/screenshot`,
      )
        .then((r) => {
          if (
            alive &&
            typeof r.dataUrl === "string" &&
            r.dataUrl.length <= 240000 &&
            /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(r.dataUrl)
          )
            setScreenshot(r.dataUrl);
        })
        .catch(() => {});
    return () => {
      alive = false;
    };
  }, [item.id, display.screenshot]);
  const [card, setCard] = useState<RichReviewCard | null>(null);
  const [wordExamples, setWordExamples] = useState<WordExamples | null>(null);
  const [chatFallback, setChatFallback] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [enriching, setEnriching] = useState(false);
  const [editing, setEditing] = useState(false);
  const [generationError, setGenerationError] = useState("");
  const generation = useRef(0);
  const generating = useRef(false);
  const contextKey = JSON.stringify(item.context ?? []);
  useEffect(() => {
    let alive = true;
    ++generation.current;
    generating.current = false;
    setCard(null);
    setWordExamples(null);
    setChatFallback(false);
    setError("");
    setEnriching(false);
    setGenerationError("");
    if (!matchesLanguage(item.lang, "ja")) {
      setError("Rich card details are currently available for Japanese.");
      return;
    }
    async function loadPassageDetails() {
      setChatFallback(true);
      try {
        const key = JSON.stringify([
          item.episodeId,
          item.lang,
          item.focus,
          item.lineText,
          studyContext || item.context,
        ]);
        const load = () => loadWordExamples(item, studyContext);
        const result = studyCache
          ? await studyCache.examples(key, load)
          : await load();
        if (alive) setWordExamples(result);
      } catch {
        if (alive) setError("Couldn’t load AI examples and explanation.");
      }
    }
    loadReviewCard(item)
      .then((r) => {
        if (!alive) return;
        setCard(r);
        if (
          r.source === "savi" &&
          !r.instructions?.trim() &&
          needsPassageExplanation(item, studyContext)
        )
          void loadPassageDetails();
        else if (kanjiFirst && r.source === "savi" && !r.enriched)
          void generateDetails();
      })
      .catch(async (failure) => {
        if (!alive) return;
        if (kanjiFirst && failure instanceof MissingCloudCardRoute) {
          await loadPassageDetails();
          return;
        }
        if (alive)
          setError(
            "Extra card details could not load. You can still rate this item.",
          );
      });
    return () => {
      alive = false;
      ++generation.current;
    };
  }, [
    item.id,
    item.focus,
    item.lineText,
    item.episodeId,
    item.lang,
    contextKey,
    studyCache,
    studyContext,
    kanjiFirst,
    attempt,
  ]);
  async function generateDetails() {
    if (generating.current) return;
    const requestGeneration = generation.current;
    generating.current = true;
    setEnriching(true);
    setGenerationError("");
    try {
      const result = await loadReviewCard(item, true);
      if (requestGeneration !== generation.current) return;
      if (!result.enriched) throw Error("No AI details returned");
      setCard(result);
    } catch {
      if (requestGeneration === generation.current)
        setGenerationError(
          "AI could not generate these details. Your dictionary details are " +
            "still available.",
        );
    } finally {
      if (requestGeneration === generation.current) {
        generating.current = false;
        setEnriching(false);
      }
    }
  }
  const sections = useMemo(() => {
    const parsed = card ? splitCardSections(card.html) : {};
    // The word dialog already translates the source line with its transcript.
    if (onStudyNotes)
      for (const el of parsed.context ?? [])
        el.querySelector(".ctx-translation")?.remove();
    return parsed;
  }, [card?.html, onStudyNotes]);
  useEffect(() => {
    if (!onStudyNotes) return;
    const notes = [...(sections.context ?? []), ...(sections.examples ?? [])];
    onStudyNotes(
      wordExamples
        ? JSON.stringify(wordExamples)
        : chatFallback
          ? ""
          : notes.map((el) => el.textContent).join(" "),
    );
  }, [sections, wordExamples, onStudyNotes, chatFallback]);
  const passageDetails =
    chatFallback &&
    (wordExamples ? (
      <div className="space-y-3">
        <section aria-label="In-context explanation">
          <h3 className="font-medium">In-context explanation</h3>
          <p>{wordExamples.explanation}</p>
          {wordExamples.evidence && (
            <details className="mt-2 text-sm text-muted">
              <summary className="reader-source-line">Source line</summary>
              <p lang="ja" className="border-l-2 border-border pl-3 text-text">
                {wordExamples.evidence}
              </p>
            </details>
          )}
        </section>
        <section aria-label="Example sentences" className="space-y-2">
          <h3 className="font-medium">AI-generated example sentences</h3>
          {wordExamples.examples.map((example, i) => (
            <div className={styles.example} key={i}>
              <div lang="ja" className={`${styles["example-jp"]} text-text`}>
                {example.japanese}
              </div>
              {example.reading && (
                <div lang="ja" className={styles["example-reading"]}>
                  {example.reading}
                </div>
              )}
              <div className={`${styles["example-en"]} text-text`}>
                {example.english}
              </div>
            </div>
          ))}
        </section>
      </div>
    ) : error ? (
      <p role="status">
        {error}{" "}
        <button
          className="text-accent"
          onClick={() => setAttempt((n) => n + 1)}
        >
          Retry details
        </button>
      </p>
    ) : (
      <ReviewLoadingIndicator label={"Loading AI examples and explanation…"} />
    ));
  if (chatFallback && !card)
    return (
      <div className="space-y-4 border-t border-border pt-4">
        <details open className="reading-study-disclosure">
          <summary>Examples and AI explanation</summary>
          {passageDetails}
        </details>
        {display.kanji && <OfflineKanjiDetails term={item.focus} />}
      </div>
    );
  if (error && !chatFallback)
    return (
      <>
        {display.kanji && matchesLanguage(item.lang, "ja") && (
          <OfflineKanjiDetails term={item.focus} />
        )}
        <div role="status" className="text-sm text-muted">
          {kanjiFirst && matchesLanguage(item.lang, "ja")
            ? "Online card details are unavailable."
            : error}{" "}
          <button
            className="text-accent"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Retry details
          </button>
        </div>
      </>
    );
  if (!card)
    return (
      <ReviewLoadingIndicator
        label={"Loading saved card and dictionary details…"}
      />
    );
  const visibleSections = (Object.keys(cardSections) as CardSection[]).filter(
    (k) => display[k] || (k === "meaning" && !item.meaning && !onStudyNotes),
  );
  const renderSection = (key: CardSection) => {
    if (chatFallback && (key === "examples" || key === "context")) return null;
    const elements = sections[key] ?? [];
    if (key === "screenshot" && screenshot)
      return (
        <section key={key}>
          <h3 className="mb-2 font-medium">Screenshot</h3>
          <img
            src={screenshot}
            alt="Saved episode moment"
            className="max-h-72 max-w-full rounded-xl object-contain"
          />
        </section>
      );
    if (key === "audio") {
      const name = elements
        .map((el) => el.textContent)
        .join("")
        .match(/\[sound:([^\]]+)\]/)?.[1];
      const src = name ? card.media[name] : undefined;
      return src && /^data:audio\/mp4;base64,[A-Za-z0-9+/=]+$/.test(src) ? (
        <section key={key}>
          <h3 className="mb-2 font-medium">Original Anki audio</h3>
          <audio controls src={src} className="w-full" />
        </section>
      ) : null;
    }
    if (key === "kanji" && !elements.length)
      return <OfflineKanjiDetails key={key} term={item.focus} mnemonics />;
    if (!elements.length) return null;
    if (key === "context") {
      if (card.source === "savi" && !card.enriched) return null;
      const hasExplanation = elements.some((element) => {
        const body = element.cloneNode(true) as Element;
        body
          .querySelectorAll(".section-title, .ctx-translation")
          .forEach((node) => node.remove());
        return body.textContent?.trim();
      });
      if (!hasExplanation) return null;
    }
    return (
      <section
        key={key}
        data-card-section={key}
        aria-label={cardSections[key]}
        className={key === "kanji" ? "coast-kanji-grid" : "space-y-2"}
      >
        <h3 className="font-medium">
          {cardSections[key]}
          {key === "pitch" && card.source === "savi" ? " · AI suggestion" : ""}
        </h3>
        {elements.map((el, i) => safeCardNode(el, card.media, i))}
      </section>
    );
  };
  const inline: CardSection[] = kanjiFirst
    ? ["kanji"]
    : ["reading", "meaning", "kanji"];
  const reading = sections.reading?.[0]?.textContent?.trim();
  const useFollowUp = episodeCard || insideSheet;
  const extraDetails = (
    <div className="space-y-4">
      {passageDetails}
      {!chatFallback && display.context && !onStudyNotes && !useFollowUp && (
        <ReviewPromptEditor
          key={item.id}
          item={item}
          card={card}
          onRegenerated={(next) => {
            setGenerationError("");
            setCard(next);
          }}
          disabled={enriching}
          onBusyChange={setEditing}
        />
      )}
      {!chatFallback && (card.source === "anki" || card.enriched) && (
        <p className="text-xs text-muted">
          {card.source === "anki"
            ? "From your imported Anki card"
            : "Dictionary readings and kanji · AI-generated explanations"}
        </p>
      )}
      {card.source === "savi" &&
        !card.enriched &&
        (useFollowUp || !display.context) && (
          <button
            type="button"
            disabled={enriching || editing}
            onClick={() => void generateDetails()}
            className="coast-generate-details"
          >
            {enriching ? (
              <LoadingLabel>Generating AI details…</LoadingLabel>
            ) : generationError ? (
              "Retry AI details"
            ) : (
              "Generate AI details"
            )}
          </button>
        )}
      {enriching && (
        <ReviewLoadingIndicator
          label={"AI is generating your explanation… You can keep reviewing."}
        />
      )}
      {generationError && (
        <p role="alert" className="text-sm text-danger">
          {generationError}
        </p>
      )}
      {visibleSections
        .filter(
          (key) => !inline.includes(key) && !(episodeCard && key === "pitch"),
        )
        .map(renderSection)}
    </div>
  );
  return (
    <div
      data-episode-details={episodeCard || undefined}
      className="space-y-4 border-t border-border pt-4"
    >
      {inline.filter((key) => visibleSections.includes(key)).map(renderSection)}
      {kanjiFirst ? (
        <details open className="reading-study-disclosure">
          <summary>Examples and AI explanation</summary>
          {extraDetails}
        </details>
      ) : episodeCard ? (
        <>
          <button
            className="episode-detail-trigger"
            aria-haspopup="dialog"
            onClick={() => showDetail(item.id)}
          >
            Card details
          </button>
          <ReviewDetailsSheet
            key={JSON.stringify([
              item.episodeId,
              item.id,
              item.lang,
              item.focus,
              item.lineText,
            ])}
            open={detailId === item.id}
            episode
            display={display}
            onDisplayChange={onDisplayChange}
            close={() => showDetail(null)}
            lang={item.lang}
            word={item.focus}
            reading={reading}
            source={item.episodeTitle || item.show}
            sentence={item.lineText}
            context={Array.from(studyContext || item.context?.join("\n") || "")
              .slice(0, 6000)
              .join("")}
            meaning={item.meaning ?? ""}
          >
            <div className="review-followup episode-detail-content">
              <div className="recall-word">
                <strong lang={item.lang}>{item.focus}</strong>
                {display.reading && reading && (
                  <span lang={item.lang}>{reading}</span>
                )}
                <button
                  aria-label="Play word"
                  onClick={() => speak(reading || item.focus, item.lang)}
                >
                  <Icon name="volume" size={18} />
                </button>
              </div>
              {item.meaning && <p>{item.meaning}</p>}
              {display.pitch && renderSection("pitch")}
              <h3>{item.episodeTitle}</h3>
              <SubtitleContext
                line={item.lineText}
                lang={item.lang}
                focus={item.focus}
              />
              {extraDetails}
            </div>
          </ReviewDetailsSheet>
        </>
      ) : insideSheet ? (
        extraDetails
      ) : (
        <details open key={item.id} className="reading-study-disclosure">
          <summary>Examples and AI explanation</summary>
          {extraDetails}
        </details>
      )}
    </div>
  );
}
