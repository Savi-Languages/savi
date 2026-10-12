import { ApiError, describeError } from "./api";

export function targetPreparationError(error: unknown): string {
  if (error instanceof ApiError && error.status === 412)
    return "Add an OpenSubtitles API key in Settings to prepare target words.";
  if (error instanceof ApiError && error.status === 429)
    return "The subtitle provider's daily quota is exhausted. Try again after midnight UTC.";
  if (error instanceof ApiError && error.status === 404) {
    if (/no public subtitles/i.test(error.message))
      return "No public subtitles were found for this episode. Check the episode match or try another subtitle source.";
    if (/no subtitle cues/i.test(error.message))
      return "The matched subtitle file has no usable dialogue. Check the episode match or try another subtitle source.";
  }
  return describeError(error);
}
