import { ApiError, describeError } from "./api";

export function targetPreparationError(error: unknown): string {
  if (error instanceof ApiError && error.status === 412)
    return "Add an OpenSubtitles API key in Settings to prepare target words.";
  if (error instanceof ApiError && error.status === 429)
    return "The subtitle provider's daily quota is exhausted. Try again after midnight UTC.";
  return describeError(error);
}
