export interface DrainResult {
  posted: number;
  remaining: number;
  conflicts?: number;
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
