import { langName } from "../lib/appLang";

const labels =
  typeof Intl.DisplayNames === "function"
    ? new Intl.DisplayNames(["en"], { type: "language", fallback: "none" })
    : undefined;

export function languageLabel(code: string) {
  if (!/^[a-z]{2,3}$/i.test(code)) return langName(code);
  return labels?.of(code) ?? langName(code);
}
