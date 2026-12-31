import Icon, { type IconName } from "./Icon";
import notices from "../coast/studio/notices.txt?raw";
import levels from
  "../../../../crates/savi-study/src/data/KANJI-LEVELS-LICENSE.txt?raw";

const resources: [IconName, string, string][] = [
  ["book", "JMdict", "Japanese–English dictionary · EDRDG"],
  ["globe", "KANJIDIC2", "Kanji meanings and readings · EDRDG"],
  ["stats", "Word frequency", "Newspaper frequency bands and encounters"],
  ["volume", "Pitch accent", "AI suggestions are labeled separately."],
  ["headphones", "Speech", "Recorded audio and available device voices"],
];

export default function ReadingCredits() {
  return (
    <section className="reading-credits">
      <p>
        Study tools in Soak use Japanese dictionary, kanji and frequency data.
        Frequency bands reflect newspaper usage.
      </p>
      <h3>Language resources</h3>
      {resources.map(([icon, name, detail]) => (
        <div key={name}>
          <Icon name={icon} />
          <strong>
            {name}
            <small>{detail}</small>
          </strong>
        </div>
      ))}
      <aside>
        <Icon name="info" size={18} />
        <a
          href="https://www.edrdg.org/edrdg/licence.html"
          target="_blank"
          rel="noreferrer"
        >
          Dictionary and kanji data from the Electronic Dictionary Research and
          Development Group · License
        </a>
      </aside>
      <details>
        <summary>Kanji level credits and license</summary>
        <p>
          Unofficial kanji JLPT levels from David Luz Gouveia’s kanji-data
          (MIT), based on Jonathan Waller’s JLPT resources.{" "}
          <a
            href={
              "https://github.com/davidluzgouveia/kanji-data/blob/master/" +
              "LICENSE"
            }
            target="_blank"
            rel="noreferrer"
          >
            Kanji data license
          </a>
        </p>
        <pre>{levels}</pre>
      </details>
      <details>
        <summary>Font and icon licenses</summary>
        <pre>{notices}</pre>
      </details>
    </section>
  );
}
