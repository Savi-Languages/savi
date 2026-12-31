export interface DrainResult {
  posted: number;
  remaining: number;
  conflicts?: number;
  gradeConflicts?: number;
  expired?: number;
  waitingForServer?: number;
}

export function describeQueueDrain(result: DrainResult): string {
  if (result.waitingForServer)
    return (
      `${describeQueueDrain({ ...result, waitingForServer: undefined })} ` +
      `${result.waitingForServer} listening uploads are waiting for a ` +
      `compatible server.`
    );
  if (result.expired)
    return (
      `${describeQueueDrain({ ...result, expired: undefined })} ` +
      `The server declined ${result.expired} listening ` +
      `retr${result.expired === 1 ? "y" : "ies"} as expired.`
    );
  if (result.gradeConflicts) {
    const count = result.gradeConflicts;
    const summary = result.conflicts
      ? describeQueueDrain({ ...result, gradeConflicts: undefined })
      : `Sent ${result.posted}. ${result.remaining} still queued.`;
    return (
      `${summary} The server couldn’t accept ${count} episode ` +
      `rating${count === 1 ? "" : "s"}. ` +
      (count === 1 ? "It stays" : "They stay") +
      " on this device. Retry sync when the affected cards are available."
    );
  }
  if (result.conflicts)
    return (
      `Sent ${result.posted}. ${result.conflicts} listening ` +
      `event${result.conflicts === 1 ? "" : "s"} ` +
      `need${result.conflicts === 1 ? "s" : ""} sync repair and ` +
      `remain${result.conflicts === 1 ? "s" : ""} safely stored; ` +
      `${result.remaining} total still queued.`
    );
  return result.remaining === 0
    ? `Synced ${result.posted} event${result.posted === 1 ? "" : "s"}.`
    : `Sent ${result.posted}, ${result.remaining} still queued (backend ` +
        `unreachable?).`;
}
