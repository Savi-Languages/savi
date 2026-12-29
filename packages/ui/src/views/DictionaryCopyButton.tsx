import { useState } from "react";
import type { ReadingStudyCache } from "../lib/readingStudyCache";
import type { DictResponse } from "../lib/types";

export default function DictionaryCopyButton({
  cache,
  data,
  lang,
  term,
  saved,
  className,
  onSavedChange,
  onError,
}: {
  cache: ReadingStudyCache;
  data: DictResponse;
  lang: string;
  term: string;
  saved: boolean;
  className?: string;
  onSavedChange(saved: boolean): void;
  onError(error?: "save" | "change"): void;
}) {
  const [busy, setBusy] = useState(false);

  async function update() {
    if (busy) return;
    setBusy(true);
    onError();
    try {
      if (saved) {
        await cache.removeDictionary(lang, term);
      } else if (!(await cache.saveDictionary(lang, term, data))) {
        onError("save");
        return;
      }
      onSavedChange(!saved);
    } catch {
      onError("change");
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      className={className}
      disabled={busy}
      onClick={update}
    >
      {saved ? "Remove saved copy" : "Save offline"}
    </button>
  );
}
