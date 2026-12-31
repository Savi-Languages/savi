import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { matchesLanguage } from "../lib/languageTag";
import { sourceKey, studyProgress } from "../lib/studyProgress";
import { usePageSnapshot } from "../lib/usePageSnapshot";
import {
  isSaved,
  watchReviewRequest,
  type WatchReviewItem,
} from "../lib/watchReview";

type OpenList = {
  store: ReturnType<typeof studyProgress>;
  lang: string;
  removed: (key: string) => void;
};
const openLists = new Set<OpenList>();

export function useSavedItems(lang: string, savedOnly = false) {
  const [items, setItems] = usePageSnapshot<WatchReviewItem[] | undefined>(
    (savedOnly ? "bookmarks:" : "saved:") + lang,
    undefined,
  );
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  // Saved and Search remount per account and language. Keep the owner of
  // this list even if a dialog outlives a change of account.
  const [store] = useState(studyProgress);
  const latest = useRef(items);
  const reading = useRef<AbortController | null>(null);
  const publish = useCallback(
    (next: WatchReviewItem[] | undefined) => {
      latest.current = next;
      setItems(next);
    },
    [setItems],
  );

  // A learner may leave Saved while a removal is pending, then reopen it
  // with a newer list. Only the currently mounted lists own their snapshots.
  useLayoutEffect(() => {
    if (!savedOnly) return;
    const list = {
      store,
      lang,
      removed(key: string) {
        reading.current?.abort();
        publish(latest.current?.filter((i) => sourceKey(i) !== key));
        setRetry((v) => v + 1);
      },
    };
    openLists.add(list);
    return () => {
      openLists.delete(list);
    };
  }, [store, lang, savedOnly, publish]);

  useEffect(() => {
    const request = new AbortController();
    reading.current = request;
    setFailed(false);
    void watchReviewRequest<{ items: WatchReviewItem[] }>(
      savedOnly ? "?saved=true" : "",
      "GET",
      undefined,
      request.signal,
    )
      .then((data) => {
        if (request.signal.aborted) return;
        store.check();
        publish(
          data.items
            .filter(
              (i) =>
                matchesLanguage(i.lang, lang) &&
                (savedOnly
                  ? isSaved(i)
                  : isSaved(i) || (!i.dismissed && i.state === "scheduled")),
            )
            .sort((a, b) => b.createdAtMs - a.createdAtMs),
        );
      })
      .catch(() => {
        if (!request.signal.aborted) setFailed(true);
      });
    return () => request.abort();
  }, [lang, retry, savedOnly, store, publish]);
  async function remove(item: WatchReviewItem) {
    store.check();
    const key = sourceKey(item);
    const copies = latest.current?.filter(
      (i) => sourceKey(i) === key && isSaved(i),
    );
    for (const row of copies?.length ? copies : [item])
      await store.write(row, "remove_bookmark");
    store.check();
    let updated = false;
    for (const list of openLists) {
      if (list.store !== store || list.lang !== lang) continue;
      list.removed(key);
      updated = true;
    }
    if (!updated) setItems(undefined);
  }
  return { items, failed, retry, setRetry, remove };
}
