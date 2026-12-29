import { ReaderToggle, ReaderSelect } from "./ReaderControls";
import PreferenceSwitch from "./PreferenceSwitch";
import { useState } from "react";
import { readingAccountScope } from "../lib/readingRepository";
import {
  readingSizes,
  type ReadingPreferences,
  useReadingPreferences,
} from "../lib/readingPreferences";
import { useAppLang } from "../lib/appLang";
import "./readerAppearance.css";
export default function ReaderAppearance() {
  const lang = useAppLang();
  const scope = readingAccountScope();
  return <AppearanceOptions key={scope} scope={scope} lang={lang} />;
}
function AppearanceOptions({ scope, lang }: { scope: string; lang: string }) {
  const { preferences, update, status } = useReadingPreferences(scope);
  return (
    <>
      <TextAppearance
        prefs={preferences}
        update={update}
        lang={lang}
        hasReadings={lang === "ja"}
      />
      {status && <p role="status">{status}</p>}
    </>
  );
}
export function TextAppearance({
  prefs,
  update,
  lang,
  hasReadings,
  sample,
}: {
  prefs: ReadingPreferences;
  update: (next: Partial<ReadingPreferences>) => void;
  lang: string;
  hasReadings: boolean;
  sample?: string;
}) {
  const [listening, listen] = useState(false);
  return (
    <div className="coast-type">
      <div
        className="type-sample"
        data-face={prefs.typeface}
        data-spacing={prefs.spacing}
        data-night={prefs.night}
        data-size={listening ? prefs.listenSize : prefs.readSize}
        lang={sample || lang === "ja" ? lang : "en"}
      >
        {sample ||
          (lang === "ja" ? (
            <>
              そこから見える<ruby>海{prefs.furigana && <rt>うみ</rt>}</ruby>
              は、まるで<ruby>銀色{prefs.furigana && <rt>ぎんいろ</rt>}</ruby>の
              <ruby>鏡{prefs.furigana && <rt>かがみ</rt>}</ruby>のようだった。
            </>
          ) : (
            "The sea looked just like a silver mirror."
          ))}
      </div>
      <ReaderSelect
        label="Type"
        value={prefs.typeface}
        options={[
          ["serif", lang === "ja" ? "Mincho" : "Serif"],
          ["sans", "Sans"],
        ]}
        onChange={(typeface) => update({ typeface })}
      />
      {(["read", "listen"] as const).map((mode) => (
        <label key={mode}>
          {mode === "read" ? "Reading" : "Listening"} size
          <select
            aria-label={
              mode === "read" ? "Reading text size" : "Listening text size"
            }
            value={prefs[`${mode}Size`]}
            onFocus={() => listen(mode === "listen")}
            onChange={(e) => {
              listen(mode === "listen");
              update({ [`${mode}Size`]: Number(e.target.value) });
            }}
          >
            {readingSizes.map((n) => (
              <option key={n} value={n}>
                {n} px
              </option>
            ))}
          </select>
        </label>
      ))}
      <ReaderSelect
        label="Line spacing"
        value={prefs.spacing}
        options={[
          ["compact", "Compact"],
          ["relaxed", "Relaxed"],
          ["wide", "Wide"],
        ]}
        onChange={(spacing) => update({ spacing })}
      />
      <ReaderToggle
        label="Night reading"
        description="Reduce glare with deep ocean tones."
        checked={prefs.night}
        onChange={(night) => update({ night })}
      />
      {hasReadings && lang === "ja" && <h3>Japanese</h3>}
      {hasReadings && (
        <PreferenceSwitch
          className="coast-after"
          checked={prefs.furigana}
          onChange={(furigana) => update({ furigana })}
          role="checkbox"
        >
          {lang === "ja" ? "Furigana" : "Pronunciation guides"}
        </PreferenceSwitch>
      )}
    </div>
  );
}
