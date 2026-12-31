import { api, drainSoon, queue } from "./instances";
import { episodeContact } from "./vocabularyEvidence";
import { recordLineCheck } from "./wordHistory";
import { studyProgress } from "./studyProgress";
import { watchReviewRequest, type WatchReviewItem } from "./watchReview";

export function episodeRating(
  target: WatchReviewItem,
  grade: number,
  prompt: { production?: boolean; heard?: boolean } = {},
) {
  const owner = queue.currentOwner();
  const scope = queue.currentScope();
  const name = ["again", "hard", "good", "easy"][grade - 1];
  if (!owner || !scope || !name) throw Error("Reopen review to save ratings.");
  const manual = (target.state ?? "scheduled") !== "scheduled";
  const rating = manual ? "episode_" + name : name;
  const actionId = crypto.randomUUID();
  const ts = Date.now();
  const channel =
    target.learningKind === "listening"
      ? prompt.heard
        ? "listening"
        : null
      : prompt.production
        ? "production"
        : "reading";
  const payload = {
    actionId,
    rating,
    ...(channel ? { history: { direction: channel, at: ts } } : {}),
  } satisfies Omit<
    import("./queue/events").QueuePayloadMap["episodeGrade"],
    "itemId"
  >;
  const current = () =>
    owner === queue.currentOwner() && scope === queue.currentScope();
  const progress = studyProgress();
  let canUndo = true;
  let sending = false;
  let recorded = false;
  function record() {
    if (recorded || !current()) return;
    recorded = true;
    episodeContact(owner, target, rating, actionId, channel, ts);
    if (!channel) return;
    void recordLineCheck(target, actionId, ts, channel, grade).catch(() => {
      // A full cache must not turn a committed grade into a retry.
    });
  }

  async function enqueue() {
    // The accompanying vocabulary event uses actionId as its queue key.
    await queue.enqueue(
      "episodeGrade",
      { itemId: target.id, ...payload },
      { owner, scope, ts, id: "episodeGrade:" + actionId },
    );
    canUndo = false;
    record();
    drainSoon();
  }

  let queued: Promise<void> | undefined;
  function persist() {
    return (queued ??= enqueue().catch((error) => {
      queued = undefined;
      throw error;
    }));
  }

  async function write(leaving: boolean) {
    let updated: WatchReviewItem | undefined;
    if (leaving || !current() || !api.token) {
      await persist();
    } else {
      sending = true;
      try {
        updated = await watchReviewRequest<WatchReviewItem>(
          "/" + encodeURIComponent(target.id),
          "PUT",
          payload,
        );
        canUndo = false;
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (status && status < 500 && ![408, 429].includes(status)) throw err;
        // The server may have applied the grade before the reply was lost.
        // Even if local storage fails, retry only this same action ID.
        canUndo = false;
        await persist();
      } finally {
        sending = false;
      }
    }
    if (updated && current()) progress.confirm(updated);
    record();
    return updated;
  }

  // Rating a new card, leaving the shelf and pagehide can overlap.
  let saving: Promise<WatchReviewItem | undefined> | undefined;
  return {
    target,
    grade,
    heard: prompt.heard === true,
    current,
    canUndo: () => canUndo && !sending,
    save(leaving = false) {
      // A page can close before the outstanding PUT settles. Start the
      // local write now and reuse its action ID if the server saw both.
      if (leaving && sending && saving) {
        const request = saving;
        return persist().then(
          () => undefined,
          () => request,
        );
      }
      return (saving ??= write(leaving).catch((err) => {
        saving = undefined;
        throw err;
      }));
    },
  };
}
