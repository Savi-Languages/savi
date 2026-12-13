import { studyApi } from "./studyApi";
import { matchesLanguage } from "./languageTag";
import { api } from "./instances";
import { partOfSpeechLabel } from "./partOfSpeech";
import type { WatchReviewItem } from "./watchReview";
export interface RichReviewCard {
  html: string;
  source: "savi" | "anki";
  enriched: boolean;
  media: Record<string, string>;
  prompt?: string;
  promptStatus?: "sent" | "prepared";
  instructions?: string;
}
export const cardSections = {
  reading: "Word reading",
  pitch: "Pitch accent",
  screenshot: "Screenshot",
  audio: "Original Anki audio",
  meaning: "Meaning and usage",
  kanji: "Kanji and mnemonics",
  examples: "Example sentences",
  similar: "Similar words",
  opposites: "Opposites",
  note: "Language notes",
  furigana: "Sentence reading",
  context: "In-context explanation",
} as const;
export type CardSection = keyof typeof cardSections;
export type CardDisplay = Record<CardSection, boolean>;
const defaults: CardDisplay = {
  reading: true,
  pitch: true,
  screenshot: true,
  audio: true,
  meaning: false,
  kanji: true,
  examples: false,
  similar: false,
  opposites: false,
  note: false,
  furigana: true,
  context: true,
};
export function frontAudioEnabled() {
  try {
    return localStorage.getItem("savi.frontAudio") !== "off";
  } catch {
    return true;
  }
}
export function readCardDisplay(): CardDisplay {
  try {
    const saved = JSON.parse(
      localStorage.getItem("savi.reviewCardDisplay") ?? "{}",
    );
    return Object.fromEntries(
      Object.entries(defaults).map(([key, value]) => [
        key,
        typeof saved?.[key] === "boolean" ? saved[key] : value,
      ]),
    ) as CardDisplay;
  } catch {
    return { ...defaults };
  }
}
export function saveCardDisplay(display: CardDisplay): void {
  try {
    localStorage.setItem("savi.reviewCardDisplay", JSON.stringify(display));
  } catch {
    /* usable for this session even without storage */
  }
}
export class MissingCloudCardRoute extends Error {}

async function fetchReviewCard(
  item: WatchReviewItem,
  enrich = false,
  options: {
    instructions?: string;
    promptOnly?: boolean;
    defaultPrompt?: boolean;
  } = {},
): Promise<RichReviewCard> {
  if (item.lang && !matchesLanguage(item.lang, "ja"))
    throw Error("Rich card details currently support Japanese only.");
  const daemonApi = studyApi();
  const response = await daemonApi.fetchRaw(
    `${daemonApi.baseUrl}/v2/review/card`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${daemonApi.token ?? ""}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        ...options,
        enrich,
        lang: "ja",
        episodeId: item.episodeId,
        lineText: item.lineText,
        term: item.focus,
        context: item.context ?? [],
      }),
    },
  );
  if (!response.ok) {
    if (
      daemonApi === api &&
      (response.status === 404 || response.status === 405)
    )
      throw new MissingCloudCardRoute("The cloud card route is unavailable.");
    const detail = await response.json().catch(() => null);
    throw Error(
      detail?.error ??
        "Card details are unavailable. Your previous explanation is unchanged.",
    );
  }
  return response.json();
}
export function splitCardSections(
  html: string,
): Partial<Record<CardSection, Element[]>> {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const tag of doc.querySelectorAll(".sense > .pos")) {
    if (!tag.childElementCount)
      tag.textContent = partOfSpeechLabel(tag.textContent ?? "");
  }
  const result: Partial<Record<CardSection, Element[]>> = {};
  const selectors: Partial<Record<CardSection, string>> = {
    reading: ".reading",
    pitch: ".pitch",
    screenshot: ".savi-shot",
    audio: ".savi-audio",
  };
  for (const [key, selector] of Object.entries(selectors))
    result[key as CardSection] = Array.from(doc.querySelectorAll(selector!));
  const titles: Record<string, CardSection> = {
    Kanji: "kanji",
    Meaning: "meaning",
    Examples: "examples",
    "Similar Words": "similar",
    Opposites: "opposites",
    Note: "note",
    読み方: "furigana",
    "In Context": "context",
    Dictionary: "meaning",
  };
  for (const section of doc.querySelectorAll(".section")) {
    const title = section.querySelector(".section-title")?.textContent ?? "";
    const key = Object.entries(titles).find(([name]) =>
      title.includes(name),
    )?.[1];
    if (key) (result[key] ??= []).push(section);
  }
  return result;
}

// Share pending work across quick back/forward navigation. Successful AI work
// is retained in a bounded, account-scoped memory cache, never browser storage.
const requests = new Map<string, Promise<RichReviewCard>>();
export function loadReviewCard(
  item: WatchReviewItem,
  enrich = false,
): Promise<RichReviewCard> {
  const daemonApi = studyApi();
  const identity = [
    daemonApi.baseUrl,
    daemonApi.token,
    item.lang,
    item.episodeId,
    item.focus,
    item.lineText,
    item.context,
  ];
  const key = JSON.stringify([...identity, enrich]);
  const pending = requests.get(key);
  if (pending) return pending;
  const request = fetchReviewCard(item, enrich)
    .then((result) => {
      if (enrich && !result.enriched && requests.get(key) === request)
        requests.delete(key);
      if (enrich && result.enriched && requests.get(key) === request) {
        // Reopening should display the details the learner just requested,
        // without requiring another generation click or reverting to cached
        // dictionary data.
        const savedKey = JSON.stringify([...identity, false]);
        requests.set(savedKey, request);
        if (requests.size > 32) requests.delete(requests.keys().next().value!);
      }
      return result;
    })
    .catch((error) => {
      if (requests.get(key) === request) requests.delete(key);
      throw error;
    });
  requests.set(key, request);
  if (requests.size > 32) requests.delete(requests.keys().next().value!);
  return request;
}

export function reviewCardPrompt(
  item: WatchReviewItem,
  reset = false,
  instructions?: string,
): Promise<RichReviewCard> {
  return fetchReviewCard(item, false, {
    promptOnly: true,
    defaultPrompt: reset,
    instructions,
  });
}
export async function regenerateReviewCard(
  item: WatchReviewItem,
  instructions: string,
): Promise<RichReviewCard> {
  const card = await fetchReviewCard(item, true, { instructions });
  // Invalidate pending/cached default results so reopening uses the saved
  // revision.
  requests.clear();
  return card;
}
