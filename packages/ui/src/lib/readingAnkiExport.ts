import { exportAnkiFile, hasAnkiFileExport } from "./ankiFileExport";
import { ReadingAnkiQueue } from "./readingLocalTools";
import {
  readingAccountScope,
  type ReadingRepository,
} from "./readingRepository";
import type { WatchReviewItem } from "./watchReview";
import type { DictResponse } from "./types";

export async function exportReadingAnki(input: {
  repository: ReadingRepository;
  item: WatchReviewItem;
  deck: string;
  cardType: "word" | "sentence";
  audioBase64?: string;
  reading?: string;
  dictionary: DictResponse | null;
  sourceTitle: string;
}): Promise<string> {
  const { item, deck, cardType, audioBase64, reading } = input;
  if (readingAccountScope() !== input.repository.scope)
    throw Error("Account changed. Reopen this book.");
  if (hasAnkiFileExport()) {
    const meanings =
      input.dictionary?.entries
        .flatMap((entry) =>
          entry.senses.map((sense) => sense.glosses.join("; ")),
        )
        .filter(Boolean) ?? [];
    if (!meanings.length)
      throw Error("Load a dictionary definition before exporting this card.");
    await exportAnkiFile({
      key: JSON.stringify([
        item.episodeId,
        item.lineText,
        item.focus,
        cardType,
      ]),
      deck,
      front: cardType === "word" ? item.focus : item.lineText,
      back: [
        item.focus,
        ...meanings,
        "",
        item.lineText,
        ...(item.context ?? []),
        "",
        input.sourceTitle,
      ].join("\n"),
      reading,
      audioBase64,
    });
    return "Anki deck prepared. Open the file in Anki to import your card.";
  }
  const queue = new ReadingAnkiQueue(input.repository);
  const pending = await queue.prepare(
    item,
    deck,
    cardType,
    audioBase64,
    reading,
  );
  const { noteId, alreadyExported } = await queue.send(pending);
  return alreadyExported
    ? `Anki note ${noteId} already exists. Content and audio are unchanged.`
    : `Exported to Anki · note ${noteId}`;
}
