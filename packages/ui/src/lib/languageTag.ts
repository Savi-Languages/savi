/** A study language includes regional editions with the same subtag prefix. */
export function matchesLanguage(
  tag: string | null | undefined,
  range: string,
) {
  if (!tag || !range) return false;
  const language = range.toLowerCase();
  const value = tag.toLowerCase();
  return value === language || value.startsWith(language + "-");
}
