import type { DriveFile } from "./drive";
import type { InboxItem } from "./immersionInbox";

export interface RemoteInboxItem {
  fileId: string;
  key: string;
  title: string;
  size: number;
  at: number;
}

async function fingerprint(value: string) {
  const bytes = new TextEncoder().encode(value);
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

// The local reading namespace also includes the host's API base URL. Only
// its issuer/subject portion can travel across the signed-in user's clients.
export function inboxOwner(scope: string) {
  const account = scope.slice(scope.indexOf("|") + 1);
  if (!account) throw Error("Sign in to sync your inbox.");
  return fingerprint("soak-inbox-v1:" + account);
}

export async function inboxKey(scope: string, hash: Uint8Array) {
  return fingerprint((await inboxOwner(scope)) + ":" + hash.join("."));
}

// Drive stores opaque bytes. Restore a type only for an inbox format that
// passes the local content checks, including items saved before this fix.
const types = new Map([
  ["txt", "text/plain"],
  ["md", "text/markdown"],
  ["srt", "application/x-subrip"],
  ["vtt", "text/vtt"],
  ["pdf", "application/pdf"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["mp3", "audio/mpeg"],
  ["m4a", "audio/mp4"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
  ["flac", "audio/flac"],
]);

export function inboxType(name: string) {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? undefined : types.get(name.slice(dot + 1).toLowerCase());
}

function validTitle(title: unknown): title is string {
  return (
    typeof title === "string" &&
    title.length <= 255 &&
    !/[/\\\p{Cc}\p{Cf}]/u.test(title) &&
    !!inboxType(title)
  );
}

export function inboxDescription(item: InboxItem) {
  if (!validTitle(item.title)) throw Error("Rename the file before syncing.");
  return JSON.stringify({ title: item.title, at: item.at });
}

export function remoteEntry(
  file: DriveFile,
  owner: string,
): RemoteInboxItem | undefined {
  const { appProperties, description, size } = file;
  const key = appProperties?.inboxKey;
  if (
    appProperties?.soakInbox !== owner ||
    appProperties.saviV ||
    !key ||
    !/^[a-f0-9]{64}$/.test(key) ||
    !file.id ||
    !description ||
    description.length > 2048 ||
    !size ||
    size < 1 ||
    !Number.isSafeInteger(size)
  )
    return;
  try {
    const { title, at } = JSON.parse(description);
    if (
      !validTitle(title) ||
      !Number.isSafeInteger(at) ||
      at <= 0 ||
      at > 8640000000000000
    )
      return;
    const mb = /\.(mp3|wav|m4a|ogg|flac)$/i.test(title) ? 32 : 16;
    if (size > mb * 1048576) return;
    return { key, fileId: file.id, title, size, at };
  } catch {
    // A malformed Drive description must not hide the remaining shares.
    return;
  }
}

export async function inboxBytes(response: Response, size: number) {
  if (!response.ok || !response.body) throw Error("Cannot read Drive copy.");
  const reader = response.body.getReader();
  const bytes = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > size) {
        await reader.cancel();
        throw Error("Drive file changed.");
      }
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== size) throw Error("Drive file incomplete. Retry.");
  return bytes.buffer;
}
