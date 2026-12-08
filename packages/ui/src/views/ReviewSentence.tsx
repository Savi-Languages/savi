import LoadingLabel from "./LoadingLabel";
import { useEffect, useId, useRef, useState } from "react";
import { studyApi } from "../lib/studyApi";

type Token = { text: string; lemma?: string | null; reading?: string | null };
type Entry = {
  readings: string[];
  senses: { glosses: string[]; pos: string[] }[];
};
type Kanji = {
  kanji: string;
  keyword: string;
  on: string[];
  kun: string[];
  components: string[];
  communityStory?: string | null;
};
type Lookup = { entries: Entry[]; kanji: Kanji[] };
async function request(path: string, body?: unknown) {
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
}: {
  text: string;
  lang: string;
}) {
  const [tokens, setTokens] = useState<Token[]>([]);
  const [active, setActive] = useState<number | null>(null);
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
    setActive(null);
    setTokenError(false);
    cache.current.clear();
    request("tokenize", { lang, text })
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
      .then((result) => {
        if (!Array.isArray(result.entries)) throw Error();
        if (current) {
          const found = {
            entries: result.entries,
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
      onKeyDown={(event) => {
        if (event.key === "Escape") setActive(null);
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
                  onMouseEnter={() => setActive(index)}
                  onFocus={() => setActive(index)}
                  onClick={() => {
                    setActive(index);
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
      {tokenError ? (
        <button
          type="button"
          className="mt-2 text-xs text-accent"
          onClick={() => setAttempt((n) => n + 1)}
        >
          Word lookup unavailable · Retry
        </button>
      ) : (
        <p className="mt-2 text-xs text-muted">
          Hover or tap a word for its meaning.
        </p>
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
              <strong lang={lang}>{term}</strong>
              {token.reading && (
                <span lang={lang} className="ml-2 text-accent">
                  {token.reading}
                </span>
              )}
            </div>
            <button
              type="button"
              aria-label="Close word definition"
              className="text-sm text-muted"
              onClick={() => setActive(null)}
            >
              Close ×
            </button>
          </div>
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
              entries.slice(0, 3).map((entry, index) => (
                <div key={index}>
                  <p lang={lang} className="text-sm text-accent">
                    {entry.readings.join(" · ")}
                  </p>
                  <ul className="list-inside list-disc">
                    {entry.senses.slice(0, 3).map((sense, i) => (
                      <li key={i}>{sense.glosses.join("; ")}</li>
                    ))}
                  </ul>
                </div>
              ))
            )}
          </div>
          <p className="mt-2 text-xs text-muted">
            Dictionary meanings · choose the sense that fits the sentence.
          </p>
          {!!lookup?.kanji.length && (
            <section
              aria-label="Kanji breakdown"
              className="mt-3 border-t border-border pt-3"
            >
              <h3 className="mb-2 text-sm font-medium">Kanji breakdown</h3>
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                {lookup.kanji.map((k) => (
                  <div
                    key={k.kanji}
                    className={
                      "min-w-0 space-y-2 rounded-lg bg-surface-2 p-3 text-sm " +
                      "[overflow-wrap:anywhere]"
                    }
                  >
                    <div className="flex items-baseline gap-3">
                      <strong lang="ja" className="text-2xl">
                        {k.kanji}
                      </strong>
                      <span>{k.keyword}</span>
                    </div>
                    {!!k.on?.length && (
                      <p>
                        <span className="text-muted">On reading: </span>
                        <span lang="ja">{k.on.join(" · ")}</span>
                      </p>
                    )}
                    {!!k.kun?.length && (
                      <p>
                        <span className="text-muted">Kun reading: </span>
                        <span lang="ja">{k.kun.join(" · ")}</span>
                      </p>
                    )}
                    {!!k.components?.length && (
                      <p>
                        <span className="text-muted">Components: </span>
                        {k.components.join(" · ")}
                      </p>
                    )}
                    {k.communityStory && (
                      <details>
                        <summary className="cursor-pointer text-accent">
                          RTK story
                        </summary>
                        <p className="mt-2 leading-relaxed">
                          {k.communityStory}
                        </p>
                      </details>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </aside>
      )}
    </div>
  );
}
