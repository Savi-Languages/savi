import KanjiCard from "../coast/KanjiCard";
import { useEffect, useState } from "react";
const readingsUrl = new URL(
  "../../../../crates/savi-study/src/data/kanji-readings.json",
  import.meta.url,
);

type Entry = { o?: string[]; k?: string[]; m?: string[] };
let readings: Promise<Record<string, Entry>> | undefined;

function loadReadings() {
  return (readings ??= fetch(readingsUrl)
    .then(async (response) => {
      if (!response.ok) throw Error("Kanji readings unavailable");
      return (await response.json()) as Record<string, Entry>;
    })
    .catch((error) => {
      readings = undefined;
      throw error;
    }));
}

type Story = { kw?: string; story?: string };
const storiesUrl = new URL(
  "../../../../crates/savi-study/src/data/rtk-stories-community.json",
  import.meta.url,
);
let stories: Promise<Record<string, Story>> | undefined;
function loadStories() {
  return (stories ??= fetch(storiesUrl)
    .then(async (r) => {
      if (!r.ok) throw Error("Kanji mnemonics unavailable");
      return (await r.json()) as Record<string, Story>;
    })
    .catch((error) => {
      stories = undefined;
      throw error;
    }));
}

export default function OfflineKanjiDetails({
  term,
  mnemonics = false,
  coast = false,
  hint,
  page = false,
}: {
  term: string;
  mnemonics?: boolean;
  coast?: boolean;
  hint?: string;
  page?: boolean;
}) {
  const [choice, choose] = useState("");
  const [loading, wait] = useState(true);
  const [retry, reload] = useState(0);
  const [mnemonic, setMnemonic] = useState<Record<string, Story>>({});
  const [entries, setEntries] = useState<[string, Entry][]>([]);
  useEffect(() => {
    let active = true;
    setEntries([]);
    wait(true);
    const kanji = [...new Set(term)].filter((ch) => /\p{Script=Han}/u.test(ch));
    if (kanji.length) {
      if (mnemonics)
        void loadStories()
          .then((data) => {
            if (active) setMnemonic(data);
          })
          .catch(() => {});
      void loadReadings()
        .then((data) => {
          if (active)
            setEntries(
              kanji.filter((ch) => data[ch]).map((ch) => [ch, data[ch]]),
            );
        })
        .catch(() => {})
        .finally(() => {
          if (active) wait(false);
        });
    } else wait(false);
    return () => {
      active = false;
    };
  }, [term, mnemonics, retry]);
  const characters = [...new Set(term)].filter(
    (ch) => entries.some(([key]) => key === ch) || mnemonic[ch]?.story,
  );

  function card(ch: string) {
    const entry = entries.find(([key]) => key === ch)?.[1];
    return (
      <KanjiCard
        key={ch}
        kanji={ch}
        keyword={entry?.m?.join(" · ") || mnemonic[ch]?.kw}
        on={entry?.o}
        kun={entry?.k}
        communityStory={hint || (mnemonics ? mnemonic[ch]?.story : undefined)}
      />
    );
  }
  const credits = (
    <a
      href="https://www.edrdg.org/edrdg/licence.html"
      target="_blank"
      rel="noreferrer"
    >
      KANJIDIC · EDRDG
    </a>
  );
  if (page) {
    const ch = characters.includes(choice) ? choice : characters[0];
    if (loading) return <p role="status">Loading kanji…</p>;
    if (!ch)
      return (
        <button onClick={() => reload((n) => n + 1)}>
          No kanji data. Retry
        </button>
      );
    return (
      <div className="kanji-sheet">
        <div role="group" aria-label="Choose kanji">
          {characters.map((c) => (
            <button
              key={c}
              lang="ja"
              aria-pressed={ch === c}
              onClick={() => choose(c)}
            >
              {c}
            </button>
          ))}
        </div>
        {card(ch)}
        {credits}
      </div>
    );
  }
  if (!characters.length) return null;
  const title = coast
    ? "Kanji"
    : mnemonics
      ? "Kanji and mnemonics"
      : "Kanji breakdown";
  return (
    <section aria-label={title} className="coast-kanji-grid">
      <h3>{title}</h3>
      <div className="coast-kanji-list">{characters.map(card)}</div>
      {!coast && credits}
    </section>
  );
}
