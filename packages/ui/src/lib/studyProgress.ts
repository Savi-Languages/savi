import { useEffect, useSyncExternalStore } from "react";
import { guardAccount } from "./accountSubject";
import { api } from "./instances";
import {
  isSaved,
  watchReviewRequest,
  type WatchReviewItem,
} from "./watchReview";

type Action =
  "remove_bookmark" | "bookmark" | "admit" | "already_known" | "listening";
type Source = Pick<
  WatchReviewItem,
  "lang" | "episodeId" | "focus" | "lineStartMs" | "lineText" | "textTiming"
>;
const sourceKey = (row: Source) =>
  JSON.stringify([
    row.lang,
    row.episodeId,
    row.textTiming === "untimed" ? row.lineText.trim() : row.lineStartMs,
    row.focus.trim(),
  ]);
const wordKey = (row: Source) =>
  JSON.stringify([row.lang, row.focus.replace(/\s/gu, "").toLowerCase()]);
type Target = Source & { meaning?: string };
const pointKey = (row: Target) =>
  JSON.stringify([wordKey(row), row.meaning?.trim() || ""]);
export const generatedReason = "Generated from episode";

export function scheduled(row: WatchReviewItem) {
  return (
    !row.dismissed &&
    row.feedback !== "already_known" &&
    (row.state ?? "scheduled") === "scheduled"
  );
}

/**
 * One account at a time. No subtitle text or credentials go into local
 * storage.
 */
class StudyProgress {
  readonly check = guardAccount(api);
  private rows = new Map<string, WatchReviewItem>();
  private bookmarks = new Map<string, WatchReviewItem>();
  private listening = new Map<string, WatchReviewItem>();
  private known = new Map<string, WatchReviewItem>();
  private learning = new Map<string, WatchReviewItem>();
  private version = 0;
  private synced = 0;
  private loading?: Promise<void>;
  private changes = new Map<string, WatchReviewItem>();
  private listeners = new Set<() => void>();
  private ongoing = new Map<string, Promise<WatchReviewItem>>();
  private attempts = new Map<string, string>();
  readonly generating = new Set<string>();

  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  snapshot = () => this.version;
  private publish() {
    this.version++;
    for (const notify of this.listeners) notify();
  }
  private index(row: WatchReviewItem) {
    if (
      !row.id ||
      typeof row.focus !== "string" ||
      typeof row.lineText !== "string"
    )
      return;
    // The server keeps a separate listening child at the same subtitle and
    // focus.
    if (row.learningKind === "listening") {
      this.listening.set(sourceKey(row), row);
      return;
    }
    const key = sourceKey(row);
    const mark = this.bookmarks.get(key);
    if (
      isSaved(row) &&
      (!mark ||
        mark.id === row.id ||
        (mark.kind !== "bookmark" && row.kind === "bookmark"))
    )
      this.bookmarks.set(key, row);
    else if (!isSaved(row) && mark?.id === row.id) this.bookmarks.delete(key);
    const previous = this.rows.get(key);
    if (
      previous &&
      previous.id !== row.id &&
      (scheduled(previous) || previous.feedback === "already_known") &&
      !scheduled(row) &&
      row.feedback !== "already_known"
    )
      return;
    if (previous && this.learning.get(pointKey(previous))?.id === previous.id)
      this.learning.delete(pointKey(previous));
    if (previous && this.known.get(wordKey(previous))?.id === previous.id)
      this.known.delete(wordKey(previous));
    this.rows.set(key, row);
    if (row.focus && row.feedback === "already_known")
      this.known.set(wordKey(row), row);
    if (row.focus && scheduled(row)) this.learning.set(pointKey(row), row);
  }
  confirm(row: WatchReviewItem) {
    this.check();
    this.index(row);
    if (this.loading) this.changes.set(row.id, row);
    this.publish();
  }
  get checking() {
    return !this.synced && !!this.loading;
  }
  async refresh(force = false) {
    if (this.loading) return this.loading;
    if (!force && Date.now() - this.synced < 60000) return;
    this.changes.clear();
    this.loading = watchReviewRequest<{ items: WatchReviewItem[] }>(
      "",
      "GET",
      undefined,
      AbortSignal.timeout(30000),
    )
      .then(({ items }) => {
        this.check();
        if (!Array.isArray(items)) throw Error("Review history unavailable");
        this.rows.clear();
        this.bookmarks.clear();
        this.listening.clear();
        this.known.clear();
        this.learning.clear();
        for (const row of items) this.index(row);
        // A delayed read cannot undo a local save acknowledged during that
        // request.
        for (const row of this.changes.values()) this.index(row);
        this.synced = Date.now();
      })
      .finally(() => {
        this.loading = undefined;
        this.changes.clear();
        this.publish();
      });
    if (this.checking) this.publish();
    return this.loading;
  }
  items() {
    return this.rows.values();
  }
  status(item: Target) {
    const key = sourceKey(item);
    const row = this.rows.get(key);
    const audio = this.listening.get(key);
    return {
      saved: this.bookmarks.has(key),
      learning:
        (!!row && scheduled(row)) ||
        (!!item.focus && this.learning.has(pointKey(row ?? item))),
      listening: !!audio && !audio.dismissed,
      known: !!item.focus && this.known.has(wordKey(item)),
    };
  }
  async write(item: WatchReviewItem, action: Action): Promise<WatchReviewItem> {
    this.check();
    const key = sourceKey(item);
    // Context saves are per passage. Learning and knowledge are shared across
    // passages.
    const lock = item.focus ? wordKey(item) : key;
    const running = this.ongoing.get(lock);
    if (running) {
      await running;
      return this.write(item, action);
    }
    const task = this.commit(key, item, action);
    this.ongoing.set(lock, task);
    try {
      return await task;
    } finally {
      this.ongoing.delete(lock);
    }
  }
  private async commit(key: string, item: WatchReviewItem, action: Action) {
    const audio = this.listening.get(key);
    if (action === "listening" && audio) {
      if (!audio.dismissed) return audio;
      const restored = await watchReviewRequest<WatchReviewItem>(
        "/" + encodeURIComponent(audio.id),
        "PUT",
        { rating: "restore", actionId: crypto.randomUUID() },
      );
      this.confirm(restored);
      return restored;
    }
    const bookmark = this.bookmarks.get(key);
    if (action === "bookmark" && bookmark) return bookmark;
    let saved =
      action === "remove_bookmark"
        ? item.id
          ? item
          : bookmark
        : this.rows.get(key);
    if (action === "remove_bookmark" && !saved) throw Error("Reopen Saved.");

    if (item.focus && (action === "admit" || action === "already_known")) {
      const known = this.known.get(wordKey(item));
      if (known) return known;
      if (action === "admit") {
        const current = this.learning.get(pointKey(saved ?? item));
        if (current) return current;
      }
    }
    if (!saved) {
      saved = await watchReviewRequest<WatchReviewItem>("", "POST", {
        ...item,
        kind: "bookmark",
        bookmarked: action === "bookmark",
      });
      this.check();
      if (!saved.id) throw Error("Could not confirm this save.");
      saved = { ...item, ...saved };
      this.confirm(saved);
    }
    if (action === "bookmark" && isSaved(saved)) return saved;
    if (
      action === "admit" &&
      (scheduled(saved) || saved.feedback === "already_known")
    )
      return saved;
    if (action === "already_known" && saved.feedback === action) return saved;
    const intent = JSON.stringify([saved.id, action]);
    const actionId = this.attempts.get(intent) ?? crypto.randomUUID();
    this.attempts.set(intent, actionId);
    const result = await watchReviewRequest<WatchReviewItem>(
      "/" + encodeURIComponent(saved.id),
      "PUT",
      { rating: action === "bookmark" ? "save_bookmark" : action, actionId },
    );
    this.check();
    this.attempts.delete(intent);
    const row = { ...saved, ...result };
    this.confirm(row);
    return row;
  }
}
let active: StudyProgress | undefined;
export function studyProgress() {
  if (active) {
    try {
      active.check();
      return active;
    } catch {
      active = undefined;
    }
  }
  return (active = new StudyProgress());
}
export function useWarmStudyProgress(enabled = true) {
  const store = studyProgress();
  useEffect(() => {
    if (enabled && api.token) void store.refresh().catch(() => {});
  }, [store, enabled]);
  return store;
}
export function useStudyProgress(enabled = true) {
  const store = useWarmStudyProgress(enabled);
  useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return store;
}
