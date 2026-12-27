import levels from "../../../../crates/savi-study/src/data/kanji-levels.json";
import sequence from "../coast/rtk-order.txt?raw";
import "../coast/kanji.css";

// The bundled estimate list omits 分. Supplement that entry using JLPT Sensei.
// https://jlptsensei.com/learn-japanese-kanji/%E5%88%86-bun-wakeru-part-minute/
const jlpt: Record<string, number> = { 分: 5, ...levels };
// Ship only the frame order. The source deck also contains personal mnemonics.
const frames = new Map(
  Array.from(sequence.replace(/\s/g, ""), (ch, i) => [ch, i + 1]),
);

export interface KanjiData {
  kanji: string;
  keyword?: string;
  on?: string[];
  kun?: string[];
  components?: string[];
  examples?: string;
  communityStory?: string | null;
}

export default function KanjiCard({
  kanji,
  keyword,
  on,
  kun,
  components,
  examples,
  communityStory,
}: KanjiData) {
  const level = jlpt[kanji];
  const frame = frames.get(kanji);
  return (
    <article className="coast-kanji-card" aria-label={kanji}>
      <strong lang="ja" className="coast-kanji-tile">
        {kanji}
      </strong>
      <div className="coast-kanji-info">
        {keyword && <b>{keyword}</b>}
        {(level || frame) && (
          <div className="coast-kanji-meta">
            {level && (
              <span title="Unofficial JLPT kanji estimate">JLPT N{level}</span>
            )}
            {frame && (
              <span title="Remembering the Kanji frame">RTK #{frame}</span>
            )}
          </div>
        )}
        {!!on?.length && (
          <div className="coast-kanji-reading">
            <span>On’yomi</span>
            <span lang="ja">{on.join(" · ")}</span>
          </div>
        )}
        {!!kun?.length && (
          <div className="coast-kanji-reading">
            <span>Kun’yomi</span>
            <span lang="ja">{kun.join(" · ")}</span>
          </div>
        )}
      </div>
      {!!components?.length && (
        <div className="coast-kanji-extra">
          Components · {components.join(" · ")}
        </div>
      )}
      {examples && (
        <div className="coast-kanji-extra" lang="ja">
          {examples}
        </div>
      )}
      {communityStory && (
        <details className="coast-kanji-extra">
          <summary>RTK story</summary>
          <p>{communityStory}</p>
        </details>
      )}
    </article>
  );
}
