import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";
// Said out loud, in the wrong language, is worse than not said at all.
//
// With no voice installed for the target language the platform does not go
// quiet — it falls back to its DEFAULT voice and reads the word with that
// language's phonics. On a stock Windows install that is US English, so a
// Spanish review session is pronounced by Microsoft David in English. For a
// language app this is not a missing feature, it is a wrong one: the learner is
// being taught an incorrect pronunciation, confidently, with no sign anything
// is amiss. `speak()` therefore refuses, and this says why.
//
// macOS ships voices for the languages it supports, so in practice this is a
// Windows screen — but nothing here is Windows-only except the shortcut link,
// which is offered when the platform can actually use it.

/**
 * Human name for a language tag ("es" → "Spanish"), falling back to the tag.
 */
export function languageName(lang: string, locale?: string): string {
  const tag = (lang ?? "").trim();
  if (!tag) return "this language";
  try {
    // Intl.DisplayNames is in every webview we target; the guard is for the
    // tag being unrecognised, which throws rather than returning undefined.
    const dn = new Intl.DisplayNames([locale ?? "en"], { type: "language" });
    return dn.of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/** Windows is the only platform with an `ms-settings:` shortcut to offer. */
export function isWindows(ua?: string): boolean {
  return /windows/i.test(
    ua ?? (typeof navigator === "undefined" ? "" : navigator.userAgent),
  );
}

interface Props {
  lang: string;
  userAgent?: string;
  close: () => void;
}
export default function MissingVoiceNotice({ lang, userAgent, close }: Props) {
  const name = languageName(lang);
  return (
    <ReadingDialog
      title={name + " voice missing"}
      onClose={close}
      sheet
      footer={
        <button className="voice-dismiss" onClick={close}>
          Continue without speech
        </button>
      }
    >
      <div className="voice-missing">
        <Icon name="muted" size={26} />
        <p>
          To protect pronunciation, Soak skips spoken words when a matching
          voice isn’t installed.
        </p>
        <p>
          {isWindows(userAgent) ? (
            <>
              Open{" "}
              <a href="ms-settings:speech">
                Windows Settings → Time &amp; language → Speech
              </a>{" "}
              and add a {name} voice under “Manage voices”.
            </>
          ) : (
            <>
              Open the system text-to-speech settings and install {name} voice
              data.
            </>
          )}
        </p>
        <small>
          Restart Soak after installing the voice. You can still listen to
          original recordings.
        </small>
      </div>
    </ReadingDialog>
  );
}
