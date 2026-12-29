/** A study language includes regional editions with the same subtag prefix. */
export function matchesLanguage(tag: string | null | undefined, range: string) {
  if (!tag || !range) return false;
  const language = range.toLowerCase();
  const value = tag.toLowerCase();
  return value === language || value.startsWith(language + "-");
}

/** A selected track can differ from the original recording language. */
export function transcriptLanguage(
  track?: string | null,
  recording?: string | null,
) {
  if (track && !matchesLanguage(track, "und")) return track;
  if (recording && !matchesLanguage(recording, "und")) return recording;
  return undefined;
}

/** Legacy analyzers can omit their language. Reject an explicit mismatch. */
export function matchesTrackLanguage(
  analysis: string | undefined,
  track: string | undefined,
) {
  return (
    !analysis ||
    !track ||
    matchesLanguage(analysis, track) ||
    matchesLanguage(track, analysis)
  );
}
