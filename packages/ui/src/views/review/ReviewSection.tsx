import {
  cardSections,
  type CardSection,
  type RichReviewCard,
} from "../../lib/reviewCard";
import { KanjiSection } from "../KanjiBreakdown";
import OfflineKanjiDetails from "../OfflineKanjiDetails";
import { safeCardNode } from "./cardMarkup";

export function ReviewSection({
  section: key,
  card,
  elements,
  focus,
  screenshot,
}: {
  section: CardSection;
  card: RichReviewCard;
  elements: Element[];
  focus: string;
  screenshot: string | null;
}) {
  if (key === "screenshot" && screenshot)
    return (
      <section>
        <h3 className="mb-2 font-medium">Screenshot</h3>
        <img
          src={screenshot}
          alt="Saved episode moment"
          className="max-h-72 max-w-full rounded-xl object-contain"
        />
      </section>
    );
  if (key === "audio")
    return <AnkiAudio elements={elements} media={card.media} />;
  if (key === "kanji" && !elements.length)
    return <OfflineKanjiDetails term={focus} mnemonics />;
  if (!elements.length) return null;
  if (key === "context" && !hasExplanation(card, elements)) return null;
  const content = elements.map((el, i) => safeCardNode(el, card.media, i));
  if (key === "kanji")
    return (
      <KanjiSection title={cardSections.kanji} variant="review">
        {content}
      </KanjiSection>
    );
  return (
    <section
      data-card-section={key}
      aria-label={cardSections[key]}
      className="space-y-2"
    >
      <h3 className="font-medium">
        {cardSections[key]}
        {key === "pitch" && card.source === "savi" ? " · AI suggestion" : ""}
      </h3>
      {content}
    </section>
  );
}

function AnkiAudio({
  elements,
  media,
}: {
  elements: Element[];
  media: RichReviewCard["media"];
}) {
  const name = elements
    .map((el) => el.textContent)
    .join("")
    .match(/\[sound:([^\]]+)\]/)?.[1];
  const src = name ? media[name] : undefined;
  return src && /^data:audio\/mp4;base64,[A-Za-z0-9+/=]+$/.test(src) ? (
    <section>
      <h3 className="mb-2 font-medium">Original Anki audio</h3>
      <audio controls src={src} className="w-full" />
    </section>
  ) : null;
}

function hasExplanation(card: RichReviewCard, elements: Element[]) {
  if (card.source === "savi" && !card.enriched) return false;
  return elements.some((element) => {
    const body = element.cloneNode(true) as Element;
    body
      .querySelectorAll(".section-title, .ctx-translation")
      .forEach((node) => node.remove());
    return body.textContent?.trim();
  });
}
