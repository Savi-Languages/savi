import {
  readingNote,
  uniqueReading,
  type WordOccurrence,
} from "../lib/readerPronunciation";
import { hiraganaReading } from "../lib/readingFurigana";
import DictionaryMeanings from "./DictionaryMeanings";
import KanjiBreakdown from "./KanjiBreakdown";
import KanjiCard, { type KanjiData } from "./KanjiCard";
import LoadingLabel from "./LoadingLabel";
import { useEffect, useId, useRef, useState } from "react";
import { matchesLanguage } from "../lib/languageTag";
import { offlineReadingDictionary } from "../lib/offlineReadingDictionary";
import { segmentReadingText } from "../lib/readingStudy";
import { studyApi } from "../lib/studyApi";
import type { DictEntry } from "../lib/types";

type Token = { text: string; lemma?: string | null; reading?: string | null };
type Lookup = {
  term: string;
  entries: DictEntry[];
  kanji: KanjiData[];
  offline?: boolean;
};
async function request(path: string, body?: unknown) {
  if (navigator.onLine === false) throw Error("Offline");
  const daemonApi = studyApi();
  const response = await daemonApi.fetchRaw(`${daemonApi.baseUrl}/v2/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${daemonApi.token ?? ""}`,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw Error("Lookup unavailable");
  return response.json();
}

/**
 * Read-only dictionary lookup. Mount per review item to clear pending results.
 */
export default function ReviewSentence({
  text,
  lang,
  onOccurrence,
}: {
  text: string;
  lang: string;
  onOccurrence?: (word?: WordOccurrence) => void;
}) {
  const [tokens, setTokens] = useState<Token[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const explicit = useRef(false);
  function choose(index: number | null) {
    explicit.current = index !== null;
    setActive(index);
  }
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const entries = lookup?.entries ?? null;
  const [error, setError] = useState("");
  const [tokenError, setTokenError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const cache = useRef(new Map<string, Lookup>());
  const panelId = useId();
  useEffect(() => {
    let current = true;
    setTokens([]);
    choose(null);
    setTokenError(false);
    cache.current.clear();
    request("tokenize", { lang, text })
      .catch(async (error) => {
        if (
          !matchesLanguage(lang, "ja") ||
          !(await offlineReadingDictionary.available())
        )
          throw error;
        return { tokens: segmentReadingText(text, lang) };
      })
      .then((result) => {
        if (
          !Array.isArray(result.tokens) ||
          result.tokens.some((t: Token) => typeof t.text !== "string") ||
          result.tokens.map((t: Token) => t.text).join("") !== text
        )
          throw Error();
        if (current) setTokens(result.tokens);
      })
      .catch(() => {
        if (current) setTokenError(true);
      });
    return () => {
      current = false;
    };
  }, [text, lang, attempt]);
  const token = active === null ? undefined : tokens[active];
  const term = token?.lemma || token?.text;
  const japanese = matchesLanguage(lang, "ja");
  const reading =
    japanese && token
      ? token.reading?.trim()
        ? hiraganaReading(token.reading.trim())
        : lookup?.term === token.text && term === token.text
          ? uniqueReading(token.text, lookup.entries)
          : undefined
      : (token?.reading ?? undefined);
  const note = token && japanese ? readingNote(token.text, reading) : undefined;
  useEffect(() => {
    if (!onOccurrence) return;
    if (active === null || !token) return onOccurrence();
    const offset = tokens
      .slice(0, active)
      .reduce((n, t) => n + t.text.length, 0);
    onOccurrence({ text: token.text, reading, offset });
  }, [active, onOccurrence, reading, token, tokens]);
  useEffect(() => {
    let current = true;
    setError("");
    setLookup(null);
    if (!term) return;
    const cached = cache.current.get(term);
    if (cached) {
      setLookup(cached);
      return;
    }
    request(`dict/${encodeURIComponent(lang)}/${encodeURIComponent(term)}`)
      .catch(async (error) => {
        const local = await offlineReadingDictionary.lookup(lang, term);
        if (!local) throw error;
        return { ...local, offline: true };
      })
      .then((result) => {
        if (
          !Array.isArray(result.entries) ||
          result.entries.some(
            (e: DictEntry) =>
              !Array.isArray(e?.readings) ||
              e.readings.some((r) => typeof r !== "string") ||
              (e.kanji != null && !Array.isArray(e.kanji)) ||
              !Array.isArray(e.senses),
          ) ||
          (result.term && result.term !== term) ||
          (result.lang && !matchesLanguage(result.lang, lang.split("-")[0]))
        )
          throw Error();
        if (current) {
          const found = {
            term,
            entries: result.entries,
            offline: result.offline === true,
            kanji: Array.isArray(result.kanji) ? result.kanji : [],
          };
          cache.current.set(term, found);
          setLookup(found);
        }
      })
      .catch(() => {
        if (current)
          setError(
            "Definition could not load. Select the word again to retry.",
          );
      });
    return () => {
      current = false;
    };
  }, [term, lang, active, lookupAttempt]);
  return (
    <div
      className="review-sentence"
      onKeyDown={(event) => {
        if (event.key === "Escape") choose(null);
      }}
    >
      <p
        lang={lang}
        className={
          "whitespace-pre-wrap text-xl font-medium leading-relaxed " +
          "sm:text-2xl"
        }
      >
        {tokens.length
          ? tokens.map((t, index) =>
              /[\p{L}\p{N}]/u.test(t.text) ? (
                <button
                  key={index}
                  type="button"
                  aria-label={`Look up ${t.text}`}
                  aria-expanded={active === index}
                  aria-controls={active === index ? panelId : undefined}
                  className={
                    `review-word inline max-w-full rounded ` +
                    `text-left transition-colors hover:bg-accent/15 ` +
                    `hover:text-accent focus-visible:outline ` +
                    `focus-visible:outline-2 focus-visible:outline-accent ` +
                    `${active === index ? "bg-accent/15 text-accent" : ""}`
                  }
                  onMouseEnter={() => {
                    // Scrolling can move a word under a stationary pointer.
                    if (!explicit.current) setActive(index);
                  }}
                  onMouseMove={(event) => {
                    if (
                      explicit.current &&
                      index !== active &&
                      (event.movementX || event.movementY)
                    ) {
                      explicit.current = false;
                      setActive(index);
                    }
                  }}
                  onFocus={() => choose(index)}
                  onClick={() => {
                    choose(index);
                    if (error) setLookupAttempt((n) => n + 1);
                  }}
                >
                  {t.text}
                </button>
              ) : (
                <span key={index}>{t.text}</span>
              ),
            )
          : text}
      </p>
      {tokenError && (
        <button
          type="button"
          className="mt-2 text-xs text-accent"
          onClick={() => setAttempt((n) => n + 1)}
        >
          Word lookup unavailable · Retry
        </button>
      )}
      {token && (
        <aside
          id={panelId}
          aria-label="Word definition"
          className={
            "mt-3 rounded-xl border border-accent/40 bg-surface p-3 text-base"
          }
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <strong lang={lang}>{token.text}</strong>
              {reading && (
                <span lang={lang} className="ml-2 text-accent">
                  {reading}
                </span>
              )}
            </div>
            <button
              type="button"
              aria-label="Close word definition"
              className="text-sm text-muted"
              onClick={() => choose(null)}
            >
              Close ×
            </button>
          </div>
          {term !== token.text && (
            <p>
              Dictionary form <span lang={lang}>{term}</span>
            </p>
          )}
          {note && <p>{note}</p>}
          <div aria-live="polite" className="mt-2 space-y-2">
            {error ? (
              <p>{error}</p>
            ) : entries === null ? (
              <p className="text-muted">
                <LoadingLabel>Looking up…</LoadingLabel>
              </p>
            ) : entries.length === 0 ? (
              <p className="text-muted">
                No dictionary entry found for this word.
              </p>
            ) : (
              <DictionaryMeanings
                key={term}
                data={{ lang, entries }}
                reading={reading}
                compact
              />
            )}
          </div>
          <p className="mt-2 text-xs text-muted">
            {lookup?.offline && <span>Offline dictionary</span>}
            {lookup?.offline ? " · " : "Dictionary meanings · "}
            Choose the sense that fits the sentence.
          </p>
          {!!lookup?.kanji.length && (
            <KanjiBreakdown title="Kanji breakdown">
              {lookup.kanji.map((k) => (
                <KanjiCard key={k.kanji} {...k} />
              ))}
            </KanjiBreakdown>
          )}
        </aside>
      )}
    </div>
  );
}
