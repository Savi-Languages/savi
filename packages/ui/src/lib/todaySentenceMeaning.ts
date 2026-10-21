import { api } from "./instances";
import { ReadingRepository } from "./readingRepository";
import { ReadingStudyCache } from "./readingStudyCache";
import { SubtitleTranslationLoader, type SubtitleTranslationCache } from "./subtitleTranslation";
import { assertTodayScope } from "./todayReviewClient";

export function createTodaySentenceMeaningLoader(scope: string, cache?: SubtitleTranslationCache) {
  // Capture the account once. Fresh study-cache readers also see translations
  // saved by the player or another card since the previous lookup.
  const repository = new ReadingRepository();
  const saved = cache ?? {
    translation: (source: string, target: string, text: string) =>
      new ReadingStudyCache(repository).translation(source, target, text),
    saveTranslation: (source: string, target: string, text: string, value: string) =>
      new ReadingStudyCache(repository).saveTranslation(source, target, text, value),
  };
  const loader = new SubtitleTranslationLoader({
    async translation(source, target, text) {
      assertTodayScope(scope);
      const value = await saved.translation(source, target, text);
      assertTodayScope(scope);
      return value;
    },
    async saveTranslation(source, target, text, value) {
      assertTodayScope(scope);
      return saved.saveTranslation(source, target, text, value);
    },
  }, async (text, target, source) => {
    assertTodayScope(scope);
    const value = await api.translate(text, target, source);
    assertTodayScope(scope);
    return value;
  });
  return async (lang: string, sentence: string): Promise<string> => {
    assertTodayScope(scope);
    const text = sentence.trim();
    if (!text) throw Error("No original sentence is available.");
    const value = /^en(?:-|$)/i.test(lang) ? text : await loader.load(lang, "en", text);
    assertTodayScope(scope);
    return value;
  };
}

let current: { scope: string; load: ReturnType<typeof createTodaySentenceMeaningLoader> } | undefined;
export async function loadTodaySentenceMeaning(scope: string, lang: string, sentence: string) {
  assertTodayScope(scope);
  if (current?.scope !== scope) current = { scope, load: createTodaySentenceMeaningLoader(scope) };
  return current.load(lang, sentence);
}
