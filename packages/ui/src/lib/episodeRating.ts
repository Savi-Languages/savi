import { api, drainSoon, queue } from "./instances";
import { episodeContact } from "./vocabularyEvidence";
import { studyProgress } from "./studyProgress";
import { watchReviewRequest, type WatchReviewItem } from "./watchReview";

export function episodeRating(target: WatchReviewItem, grade: number) {
  const owner = queue.currentOwner();
  const scope = queue.currentScope();
  const name = ["again", "hard", "good", "easy"][grade - 1];
  if (!owner || !scope || !name) throw Error("Reopen review to save ratings.");
  const manual = (target.state ?? "scheduled") !== "scheduled";
  const rating = manual ? "episode_" + name : name;
  const actionId = crypto.randomUUID();
  const ts = Date.now();
  const current = () =>
    owner === queue.currentOwner() && scope === queue.currentScope();
  const progress = studyProgress();

  async function enqueue() {
    await queue.enqueue(
      "episodeGrade",
      { itemId: target.id, rating, actionId },
      { owner, scope, ts, id: actionId },
    );
    drainSoon();
  }

  async function write(leaving: boolean) {
    let updated: WatchReviewItem | undefined;
    if (leaving || !current() || !api.token) {
      await enqueue();
    } else {
      try {
        updated = await watchReviewRequest<WatchReviewItem>(
          "/" + encodeURIComponent(target.id),
          "PUT",
          { actionId, rating },
        );
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (status && status < 500 && ![408, 429].includes(status)) throw err;
        await enqueue();
      }
    }
    if (current()) {
      if (updated) progress.confirm(updated);
      episodeContact(owner, target, rating, actionId);
    }
    return updated;
  }

  // Rating a new card, leaving the shelf and pagehide can overlap.
  let saving: Promise<WatchReviewItem | undefined> | undefined;
  return {
    target,
    grade,
    current,
    save(leaving = false) {
      return (saving ??= write(leaving).catch((err) => {
        saving = undefined;
        throw err;
      }));
    },
  };
}
