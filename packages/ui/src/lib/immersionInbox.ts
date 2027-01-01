import type { ReadingCache } from "./readingRepository";
import { inboxKey, inboxType } from "./inboxMetadata";
import { articleSource, validExcerpt } from "./articleReader";

type Kind = "Text" | "Subtitles" | "PDF" | "Audio" | "Screenshot" | "Link";
export interface InboxItem {
  id: string;
  title: string;
  kind: Kind;
  size: number;
  at: number;
  articleSource?: string;
  shareKey?: string;
  transfer?: { state: "queued" | "synced"; connection: string };
}
interface InboxFile {
  name: string;
  type: string;
  bytes: ArrayBuffer;
}

function classify(name: string, bytes: ArrayBuffer) {
  const ext = name.split(".").pop()?.toLowerCase();
  const data = new Uint8Array(bytes);
  const header = String.fromCharCode(...data.subarray(0, 16));
  if (ext === "pdf" && header.startsWith("%PDF-")) return "PDF";
  if (
    (ext === "png" && header.startsWith("\x89PNG\r\n\x1a\n")) ||
    (["jpg", "jpeg"].includes(ext!) && header.startsWith("\xff\xd8\xff"))
  )
    return "Screenshot";
  if (
    (ext === "wav" && /^RIFF....WAVE/s.test(header)) ||
    (ext === "flac" && header.startsWith("fLaC")) ||
    (ext === "ogg" && header.startsWith("OggS")) ||
    (ext === "m4a" && header.slice(4, 8) === "ftyp") ||
    (ext === "mp3" &&
      (header.startsWith("ID3") || (data[0] === 255 && data[1] >= 224)))
  )
    return "Audio";
  if (ext && ["txt", "md", "srt", "vtt"].includes(ext)) {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
    if (text && !text.includes("\0")) {
      if (ext === "srt" || ext === "vtt") return "Subtitles";
      if (/^https?:\/\/\S+$/i.test(text)) return "Link";
      return "Text";
    }
  }
  throw Error("Unsupported or empty file. Check the format and try again.");
}

export class ImmersionInbox {
  private readonly prefix: string;
  constructor(
    readonly cache: ReadingCache,
    readonly scope: string,
    private readonly current: () => string,
  ) {
    this.prefix = "account:" + scope + ":inbox:";
  }
  guard() {
    if (!this.scope || this.current() !== this.scope)
      throw Error("Account changed. Reopen your inbox.");
  }
  async list() {
    this.guard();
    const rows = await this.cache.all<InboxItem>(this.prefix + "item:");
    this.guard();
    return rows.sort((a, b) => b.at - a.at);
  }
  async add(
    file: File,
    capturedAt = Date.now(),
    expected?: { key: string; check(): void },
  ): Promise<InboxItem> {
    return this.save(file, capturedAt, expected);
  }
  async addArticle(text: string, url: string) {
    const source = articleSource(url);
    if (!source || !validExcerpt(text)) throw Error("Invalid selection.");
    const file = new File([text], "Article.txt", { type: "text/plain" });
    return this.save(file, Date.now(), undefined, source.url);
  }
  private async save(
    file: File,
    capturedAt: number,
    expected?: { key: string; check(): void },
    source?: string,
  ): Promise<InboxItem> {
    this.guard();
    const mb = /\.(mp3|m4a|ogg|wav|flac)$/i.test(file.name) ? 32 : 16;
    if (file.size > mb * 1048576) throw Error("File exceeds " + mb + " MiB.");
    const bytes = await file.arrayBuffer();
    const kind = source ? "Text" : classify(file.name, bytes);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const shareKey = source ? undefined : await inboxKey(this.scope, hash);
    if (expected && expected.key !== shareKey)
      throw Error("Drive file changed. Refresh your inbox.");
    // The same clip on two pages retains both sources. Ordinary inbox
    // identities and Drive share keys remain unchanged.
    const scoped = new TextEncoder().encode(
      this.scope + ":" + hash.join(".") + (source ? ":article:" + source : ""),
    );
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", scoped),
    );
    const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join(
      "",
    );
    const id = [
      hex.slice(0, 8),
      hex.slice(8, 12),
      "4" + hex.slice(13, 16),
      "8" + hex.slice(17, 20),
      hex.slice(20, 32),
    ].join("-");
    this.guard();
    const key = this.prefix + "item:" + id;
    const dataKey = this.prefix + "data:" + id;
    const existing = await this.cache.get<InboxItem>(key);
    this.guard();
    if (existing) {
      const present = this.cache.has
        ? await this.cache.has(dataKey)
        : !!(await this.cache.get<InboxFile>(dataKey));
      this.guard();
      if (present) return existing;
    }
    const item: InboxItem = {
      id,
      kind,
      title: existing?.kind === kind ? existing.title : file.name,
      size: file.size,
      at: existing?.at ?? capturedAt,
      ...(source ? { articleSource: source } : { shareKey }),
      ...(existing?.transfer && { transfer: existing.transfer }),
    };
    const data: InboxFile = { bytes, type: file.type, name: item.title };
    if (!this.cache.putMany) throw Error("Local storage is unavailable.");
    expected?.check();
    await this.cache.putMany([
      [dataKey, data],
      [key, item],
    ]);
    this.guard();
    return item;
  }
  async setTransfer(
    id: string,
    transfer: InboxItem["transfer"],
    check: () => void,
  ) {
    this.guard();
    const key = this.prefix + "item:" + id;
    const item = await this.cache.get<InboxItem>(key);
    if (!item) throw Error("Item removed. Refresh your inbox.");
    if (item.articleSource) throw Error("Article selections stay local.");
    let shareKey = item.shareKey;
    if (!shareKey) {
      const file = await this.file(id);
      const digest = await crypto.subtle.digest(
        "SHA-256",
        await file.arrayBuffer(),
      );
      shareKey = await inboxKey(this.scope, new Uint8Array(digest));
    }
    this.guard();
    check();
    await this.cache.put(key, { ...item, shareKey, transfer });
    this.guard();
  }
  async hasFile(id: string) {
    this.guard();
    const key = this.prefix + "data:" + id;
    const found = this.cache.has
      ? await this.cache.has(key)
      : !!(await this.cache.get(key));
    this.guard();
    return found;
  }
  async file(id: string) {
    this.guard();
    const file = await this.cache.get<InboxFile>(this.prefix + "data:" + id);
    this.guard();
    if (!file) throw Error("File missing. Share it again or remove it.");
    const type =
      !file.type || file.type === "application/octet-stream"
        ? (inboxType(file.name) ?? file.type)
        : file.type;
    return new File([file.bytes], file.name, { type });
  }
  async remove(id: string) {
    this.guard();
    const keys = [
      "account:" + this.scope + ":import-draft:inbox-" + id,
      this.prefix + "data:" + id,
      this.prefix + "item:" + id,
    ];
    if (this.cache.deleteMany) {
      await this.cache.deleteMany(keys);
    } else {
      if (!this.cache.delete) throw Error("Cannot remove this item. Retry.");
      for (const key of keys) {
        this.guard();
        await this.cache.delete(key);
      }
    }
    this.guard();
  }
}

export interface IncomingShare {
  id: string;
  label: string;
  capturedAt?: number;
  read(): Promise<File>;
  discard(): Promise<void>;
}
type Incoming = () => Promise<IncomingShare[]>;
let incoming: Incoming | undefined;
export function configureIncomingShares(reader?: Incoming) {
  incoming = reader;
}
export function incomingShares(): Promise<IncomingShare[]> {
  return incoming?.() ?? Promise.resolve([]);
}
