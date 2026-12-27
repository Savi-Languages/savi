import { LANGS, langName, setAppLang, useAppLang } from "../lib/appLang";
import { api } from "../lib/instances";
import ReadingDialog from "./ReadingDialog";
export default function LearningLanguage({ close }: { close: () => void }) {
  const lang = useAppLang();
  return (
    <ReadingDialog title="Learning language" onClose={() => close()}>
      <p className="coast-language-help">
        This changes your library, activity and suggestions. Books you’ve
        started will stay in reach.
      </p>
      <div
        className="coast-languages"
        role="group"
        aria-label="Learning language"
      >
        {(LANGS.includes(lang) ? LANGS : [lang, ...LANGS]).map((code) => {
          const english: Record<string, string> = {
            ja: "Japanese",
            fr: "French",
            de: "German",
            ko: "Korean",
            zh: "Chinese",
            es: "Spanish",
          };
          return (
            <button
              type="button"
              key={code}
              aria-pressed={lang === code}
              onClick={() => {
                if (lang !== code) setAppLang(code, api);
                close();
              }}
            >
              <span lang={code}>{langName(code)}</span>
              {english[code] && <small>{english[code]}</small>}
            </button>
          );
        })}
      </div>
    </ReadingDialog>
  );
}
