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
  /** Injectable for tests; defaults to this browser's user agent. */
  userAgent?: string;
}

export default function MissingVoiceNotice({ lang, userAgent }: Props) {
  const name = languageName(lang);
  return (
    <p className="text-sm text-muted" role="status">
      No {name} voice is installed, so Savi won’t read these words aloud —
      speaking them with an English voice would teach the wrong pronunciation.
      {isWindows(userAgent) ? (
        <>
          {" "}
          Add one in{" "}
          {/* The path is spelled out as well as linked: a webview may decline
              to launch an ms-settings: URL, and then the words are the fix. */}
          <a href="ms-settings:speech">
            Windows Settings → Time &amp; language → Speech
          </a>
          , under “Manage voices”. Restart Savi afterwards — the voice list is
          read at startup.
        </>
      ) : (
        <>
          {" "}
          Add a {name} text-to-speech voice in your system settings, then
          restart Savi.
        </>
      )}
    </p>
  );
}
