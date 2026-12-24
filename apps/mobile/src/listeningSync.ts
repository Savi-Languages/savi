import type { EngagementSessionPayload } from "@ui/lib/types";

export interface ListeningBridge {
  listeningEvents(options: {
    owner: string;
  }): Promise<{ sessions: (EngagementSessionPayload & { owner: string })[] }>;
  acknowledgeListening(options: {
    owner: string;
    ids: string[];
  }): Promise<void>;
}
/** Copy, then acknowledge; never acknowledge an in-memory-only queue. Native
 * UUIDs are also the server UUIDs, so process death between copy/ack is safe
 * even if the first copy has already uploaded. */
export function listeningSync(
  bridge: ListeningBridge,
  owner: () => string | null,
  save: (payload: EngagementSessionPayload) => Promise<unknown>,
) {
  let running = false;
  return async () => {
    if (running) return;
    const account = owner();
    if (!account) return;
    running = true;
    try {
      const { sessions } = await bridge.listeningEvents({ owner: account });
      const ids: string[] = [];
      for (const { owner: recordOwner, ...payload } of sessions) {
        if (owner() !== account) return;
        if (recordOwner !== account) continue;
        await save(payload);
        ids.push(payload.id);
      }
      if (ids.length && owner() === account)
        await bridge.acknowledgeListening({ owner: account, ids });
    } finally {
      running = false;
    }
  };
}
