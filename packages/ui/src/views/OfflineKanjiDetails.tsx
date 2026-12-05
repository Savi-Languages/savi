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

export default function OfflineKanjiDetails({ term }: { term: string }) {
  const [entries, setEntries] = useState<[string, Entry][]>([]);
  useEffect(() => {
    let active = true;
    setEntries([]);
    const kanji = [...new Set(term)].filter((ch) => /\p{Script=Han}/u.test(ch));
    if (kanji.length) {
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
  }, [term]);
  if (!entries.length) return null;
  return (
    <section aria-label="Kanji breakdown" className="space-y-2">
      <h3 className="font-medium">Kanji breakdown</h3>
      {entries.map(([ch, entry]) => (
        <div key={ch} className="rounded-lg bg-surface-2 p-3">
          <span lang="ja" className="text-2xl font-semibold mr-3">
            {ch}
          </span>
          {entry.m?.join(" · ")}
          {!!entry.o?.length && <p>On’yomi · {entry.o.join("、")}</p>}
          {!!entry.k?.length && <p>Kun’yomi · {entry.k.join("、")}</p>}
        </div>
      ))}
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
