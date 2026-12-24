import type { HeardTextPayload } from "../../../packages/ui/src/lib/types";
export type NativeHeard = HeardTextPayload & { eventId: string };
export interface HeardBridge {
  heardEvents(options: {
    owner: string;
  }): Promise<{ events: (NativeHeard & { owner: string })[] }>;
  acknowledgeHeard(options: { owner: string; ids: string[] }): Promise<void>;
}
/** The same immutable ID crosses both outboxes. Never acknowledge until the
 * durable copy succeeds; never attach a late response to a different account.
 */
export function heardSync(
  bridge: HeardBridge,
  owner: () => string | null,
  save: (event: NativeHeard) => Promise<unknown>,
) {
  let running = false;
  return async () => {
    const account = owner();
    if (running || !account) return;
    running = true;
    try {
      const { events } = await bridge.heardEvents({ owner: account });
      const ids: string[] = [];
      for (const { owner: recordOwner, ...payload } of events) {
        if (owner() !== account) return;
        if (recordOwner !== account) continue;
        await save(payload);
        ids.push(payload.eventId);
      }
      if (ids.length && owner() === account)
        await bridge.acknowledgeHeard({ owner: account, ids });
    } finally {
      running = false;
    }
  };
}
