import type { DriveClient } from "./drive";
import type { DriveStatus } from "./contracts/sync";
import type { ImmersionInbox, InboxItem } from "./immersionInbox";
import { withReadingLock } from "./reading/progress";
import {
  inboxBytes,
  inboxDescription,
  inboxKey,
  inboxOwner,
  remoteEntry,
  type RemoteInboxItem,
} from "./inboxMetadata";

export type Destination = { email: string; revision?: number };
export type InboxConnection = Destination & { id: string };

const changed =
  "Drive changed. Turn off inbox sync and confirm the account again.";

export class PendingUploads extends Error {
  constructor(
    readonly items: RemoteInboxItem[],
    names: string[],
  ) {
    super("Could not upload " + names.join(", ") + ". Refresh to retry.");
  }
}

export class InboxSync {
  private readonly key: string;
  private generation = 0;

  constructor(
    readonly store: ImmersionInbox,
    private readonly drive: DriveClient,
    private readonly status: () => Promise<DriveStatus>,
  ) {
    this.key = "account:" + store.scope + ":inbox-connection";
  }

  async connection() {
    this.store.guard();
    const saved = await this.store.cache.get<InboxConnection>(this.key);
    this.store.guard();
    if (saved?.id && saved.email) return saved;
  }

  async destination(): Promise<Destination> {
    this.store.guard();
    const status = await this.status();
    this.store.guard();
    if (!status.connected || status.pendingConfirmation || !status.googleEmail)
      throw Error("Connect and confirm Google Drive in Settings first.");
    return { email: status.googleEmail, revision: status.updatedAtMs };
  }

  private async confirm(target: Destination) {
    const current = await this.destination();
    if (current.email !== target.email || current.revision !== target.revision)
      throw Error(changed);
  }

  async enable(target: Destination) {
    return withReadingLock(this.key, async () => {
      await this.confirm(target);
      const connection = { ...target, id: crypto.randomUUID() };
      await this.store.cache.put(this.key, connection);
      this.store.guard();
      return connection;
    });
  }

  async disable() {
    this.generation++;
    await withReadingLock(this.key, async () => {
      this.store.guard();
      await this.store.cache.put(this.key, null);
      this.store.guard();
    });
  }

  private check() {
    const start = this.generation;
    return () => {
      this.store.guard();
      if (start !== this.generation) throw Error("Inbox sync stopped.");
    };
  }

  async queue(id: string, cancel = false, expected?: string) {
    const check = this.check();
    await withReadingLock(this.key, async () => {
      const connection = await this.connection();
      if (!connection) throw Error("Confirm your Drive account first.");
      if (expected && expected !== connection.id) throw Error(changed);
      check();
      await this.store.setTransfer(
        id,
        cancel
          ? undefined
          : {
              state: "queued",
              connection: connection.id,
            },
        check,
      );
    });
  }

  async remove(id: string) {
    this.generation++;
    await withReadingLock(this.key, () => this.store.remove(id));
  }

  private async remote(client: DriveClient, check: () => void) {
    const owner = await inboxOwner(this.store.scope);
    const files = await client.listInboxFiles(owner);
    check();
    const index = new Map<string, RemoteInboxItem>();
    for (const file of files) {
      const entry = remoteEntry(file, owner);
      if (entry && !index.has(entry.key)) index.set(entry.key, entry);
    }
    return index;
  }

  private async send(
    item: InboxItem,
    destination: InboxConnection,
    client: DriveClient,
    check: () => void,
  ) {
    const file = await this.store.file(item.id);
    const bytes = await file.arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const key = await inboxKey(this.store.scope, digest);
    if (item.shareKey !== key || item.size !== bytes.byteLength)
      throw Error("Local file changed. Review the item again.");
    const owner = await inboxOwner(this.store.scope);
    check();
    await this.confirm(destination);
    check();
    // A separate identity and private root copy keep raw shares out of
    // episode indexing, audio vault migration and recording cleanup.
    const created = await client.resumableCreate(
      bytes,
      "application/octet-stream",
      {
        name: "Soak-inbox-" + key + ".bin",
        parents: ["root"],
        appProperties: { soakInbox: owner, inboxKey: key },
        description: inboxDescription(item),
      },
      check,
    );
    check();
    if (
      !created.id ||
      (created.size !== undefined && created.size !== item.size)
    )
      throw Error("Incomplete upload. Retry inbox sync.");
  }

  async refresh(): Promise<RemoteInboxItem[]> {
    const check = this.check();
    return withReadingLock(this.key, async () => {
      const target = await this.connection();
      if (!target) return [];
      check();
      await this.confirm(target);
      const client = this.drive.forSession(check, () => this.confirm(target));
      const remote = await this.remote(client, check);
      const items = await this.store.list();
      const failures: string[] = [];
      for (const item of items) {
        if (!item.shareKey) continue;
        const copy = remote.get(item.shareKey);
        if (copy && (await this.store.hasFile(item.id)))
          remote.delete(item.shareKey);
        if (item.transfer?.connection !== target.id) continue;
        if (item.transfer.state === "queued") {
          try {
            // A prior PUT may have completed even if its response was lost.
            if (!copy) await this.send(item, target, client, check);
            else if (copy.size !== item.size)
              throw Error("Drive copy changed.");
            await this.store.setTransfer(
              item.id,
              { state: "synced", connection: target.id },
              check,
            );
          } catch {
            check();
            failures.push(item.title);
          }
        } else if (!copy || copy.size !== item.size) {
          // A deleted Drive copy is never automatically re-uploaded.
          await this.store.setTransfer(item.id, undefined, check);
        }
      }
      check();
      const entries = [...remote.values()].sort((a, b) => b.at - a.at);
      if (failures.length) {
        await this.confirm(target);
        check();
        throw new PendingUploads(entries, failures);
      }
      return entries;
    });
  }

  async receive(item: RemoteInboxItem, expected?: string) {
    const check = this.check();
    return withReadingLock(this.key, async () => {
      const target = await this.connection();
      if (!target) throw Error("Inbox sync is off.");
      if (expected && target.id !== expected) throw Error(changed);
      await this.confirm(target);
      const client = this.drive.forSession(check, () => this.confirm(target));
      const copy = (await this.remote(client, check)).get(item.key);
      if (!copy || copy.fileId !== item.fileId) throw Error(changed);
      const response = await client.getMedia(
        copy.fileId,
        "bytes=0-" + copy.size,
      );
      check();
      const bytes = await inboxBytes(response, copy.size);
      check();
      const file = new File([bytes], copy.title);
      const saved = await this.store.add(file, copy.at, {
        key: copy.key,
        check,
      });
      await this.store.setTransfer(
        saved.id,
        {
          state: "synced",
          connection: target.id,
        },
        check,
      );
      return saved;
    });
  }
}
