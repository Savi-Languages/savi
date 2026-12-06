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
}: {
  term: string;
  mnemonics?: boolean;
}) {
  const [mnemonic, setMnemonic] = useState<Record<string, Story>>({});
  const [entries, setEntries] = useState<[string, Entry][]>([]);
  useEffect(() => {
    let active = true;
    setEntries([]);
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
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [term, mnemonics]);
  const characters = [...new Set(term)].filter(
    (ch) => entries.some(([key]) => key === ch) || mnemonic[ch]?.story,
  );
  if (!characters.length) return null;
  const title = mnemonics ? "Kanji and mnemonics" : "Kanji breakdown";
  return (
    <section aria-label={title} className="space-y-2">
      <h3 className="font-medium">{title}</h3>
      {characters.map((ch) => {
        const entry = entries.find(([key]) => key === ch)?.[1];
        return (
          <div key={ch} className="rounded-lg bg-surface-2 p-3">
            <span lang="ja" className="text-2xl font-semibold mr-3">
              {ch}
            </span>
            {entry?.m?.join(" · ")}
            {!!entry?.o?.length && <p>On’yomi · {entry.o.join("、")}</p>}
            {!!entry?.k?.length && <p>Kun’yomi · {entry.k.join("、")}</p>}
            {mnemonics && mnemonic[ch]?.story && (
              <p className="reader-mnemonic">
                <strong>RTK mnemonic</strong> {mnemonic[ch].story}
              </p>
            )}
          </div>
        );
      })}
      <small>
        Offline kanji readings and meanings ·{" "}
        <a
          href="https://www.edrdg.org/edrdg/licence.html"
          target="_blank"
          rel="noreferrer"
        >
          KANJIDIC / EDRDG
        </a>
      </small>
    </section>
  );
}
