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
export const sourceKey = (row: Source) =>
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
  // Older scheduled rows and explicit bookmarks may refer to one target.
  private bookmarks = new Map<string, Map<string, WatchReviewItem>>();
  private savedOnly = new Set<string>();
  private listening = new Map<string, WatchReviewItem>();
  private known = new Map<string, WatchReviewItem>();
  private learning = new Map<string, WatchReviewItem>();
  private version = 0;
  private synced = 0;
  private loading?: Promise<void>;
  private changes = new Map<string, WatchReviewItem>();
  private corrections = new Set<string>();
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
    const marks = this.bookmarks.get(key);
    if (isSaved(row)) {
      const group = marks ?? new Map<string, WatchReviewItem>();
      group.set(row.id, row);
      this.bookmarks.set(key, group);
    } else if (marks?.delete(row.id) && !marks.size) this.bookmarks.delete(key);
    // A known target can be hidden from Review while staying in Saved.
    // Toggling its bookmark must not bring it back into the learning queue.
    if (this.savedOnly.has(row.id)) return;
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
  // Unlike a bookmark toggle, explicit feedback can restore an admission
  // that the previous review read hid as already covered.
  confirmDecision(row: WatchReviewItem) {
    this.check();
    this.savedOnly.delete(row.id);
    if (this.loading) this.corrections.add(row.id);
    this.confirm(row);
  }
  get checking() {
    return !this.synced && !!this.loading;
  }
  async refresh(force = false) {
    if (this.loading) return this.loading;
    if (!force && Date.now() - this.synced < 60000) return;
    this.changes.clear();
    const signal = AbortSignal.timeout(30000);
    const list = (path: string) =>
      watchReviewRequest<{ items: WatchReviewItem[] }>(
        path,
        "GET",
        undefined,
        signal,
      );
    this.loading = Promise.all([
      list(""),
      list("?saved=true").catch(() => undefined),
    ])
      .then(([{ items }, saved]) => {
        this.check();
        if (!Array.isArray(items)) throw Error("Review history unavailable");
        // An unavailable Saved list isn't evidence of a removal. Keep only
        // the scoped bookmarks that the normal review list cannot confirm.
        const savedRows = Array.isArray(saved?.items)
          ? saved.items
          : [...this.bookmarks.values()].flatMap((group) =>
              [...group.values()].filter((row) => this.savedOnly.has(row.id)),
            );
        this.rows.clear();
        this.bookmarks.clear();
        this.savedOnly.clear();
        this.listening.clear();
        this.known.clear();
        this.learning.clear();
        for (const row of items) this.index(row);
        if (savedRows.length) {
          const visible = new Set(items.map((row) => row.id));
          for (const row of savedRows) {
            if (!isSaved(row) || visible.has(row.id)) continue;
            this.savedOnly.add(row.id);
            this.index(row);
          }
        }
        // A delayed read cannot undo a local save acknowledged during that
        // request.
        for (const row of this.changes.values()) {
          if (this.corrections.has(row.id)) this.savedOnly.delete(row.id);
          this.index(row);
        }
        this.synced = Date.now();
      })
      .finally(() => {
        this.loading = undefined;
        this.changes.clear();
        this.corrections.clear();
        this.publish();
      });
    if (this.checking) this.publish();
    return this.loading;
  }
  items() {
    return this.rows.values();
  }
  // Saved-only rows and a scheduled review can share the same cue.
  *bookmarkedItems() {
    for (const group of this.bookmarks.values()) yield* group.values();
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
    const bookmarks = this.bookmarks.get(key);
    if (action === "bookmark" && bookmarks?.size) {
      const group = [...bookmarks.values()];
      return group.find((row) => row.kind === "bookmark") ?? group[0];
    }
    if (action === "remove_bookmark") {
      // Saved supplies a persisted id. In the player and reader we only
      // have a source, so clear each of its legacy and explicit flags.
      const group = item.id ? [item] : [...(bookmarks?.values() ?? [])];
      if (!group.length) throw Error("Reopen Saved.");
      let last = item;
      for (const row of group) last = await this.update(row, action);
      return last;
    }
    let saved = this.rows.get(key);

    if (item.focus && (action === "admit" || action === "already_known")) {
      const known = this.known.get(wordKey(item));
      if (known) return known;
      if (action === "admit") {
        const current = this.learning.get(pointKey(saved ?? item));
        if (current) return current;
      }
    }
    // A legacy review cannot store a phrase label via a flag-only PUT.
    // Save the explicit phrase separately and leave its schedule intact.
    const separatePhrase =
      action === "bookmark" &&
      item.reason === "Saved phrase" &&
      saved?.kind !== "bookmark" &&
      saved?.reason !== item.reason;
    if (!saved || separatePhrase) {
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
    return this.update(saved, action);
  }
  private async update(saved: WatchReviewItem, action: Action) {
    this.check();
    // Reuse the id on retries of this intent only. An intervening restore
    // ends the previous removal even if its response was lost.
    if (action === "bookmark" || action === "remove_bookmark") {
      const previous = action === "bookmark" ? "remove_bookmark" : "bookmark";
      this.attempts.delete(JSON.stringify([saved.id, previous]));
    }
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
    if (
      (action === "bookmark" && !isSaved(row)) ||
      (action === "remove_bookmark" && isSaved(row))
    )
      throw Error("This bookmark changed. Try again.");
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
