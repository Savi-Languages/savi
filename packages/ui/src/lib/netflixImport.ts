import { mediaKey, type MediaIdentity } from "./mediaIdentity";
import type { EngagementSessionPayload } from "./types";
import { localDayOf } from "./localDays";

export type DateOrder = "mdy" | "dmy" | "ymd";
export interface NetflixRow {
  title: string;
  date: string;
  ordinal: number;
  line: number;
}
export interface ImportOptions {
  account: string;
  profile: string;
  lang: string;
  timeZone: string;
  now: number;
}
export type ImportStatus =
  | "ready"
  | "needs-match"
  | "needs-runtime"
  | "already-imported"
  | "already-captured"
  | "needs-capture-match"
  | "future-date"
  | "queued";
const DAY = 86_400_000;

export function importAccount(token: string | null): string {
  if (token?.startsWith("dev:") && token.length > 4) return token.slice(4);
  try {
    const segment = (token ?? "")
      .split(".")[1]
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    const { sub } = JSON.parse(atob(segment));
    if (typeof sub === "string" && sub) return sub;
  } catch {
    /* surfaced below */
  }
  throw new Error("Sign in before importing Netflix history.");
}
export function dateParts(raw: string, order: DateOrder): string {
  const parts = raw
    .trim()
    .split(/[\/.-]/)
    .map((part) => part.trim());
  const [year, month, day] =
    order === "ymd"
      ? parts
      : order === "dmy"
        ? [parts[2], parts[1], parts[0]]
        : [parts[2], parts[0], parts[1]];
  if (
    parts.length !== 3 ||
    !/^(?:\d{2}|\d{4})$/.test(year) ||
    !/^\d{1,2}$/.test(month) ||
    !/^\d{1,2}$/.test(day)
  )
    throw new Error("Invalid date");
  let y = Number(year);
  const m = Number(month),
    d = Number(day);
  if (year.length === 2) y += y >= 97 ? 1900 : 2000; // Netflix began in 1997.
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    y < 1997 ||
    m < 1 ||
    m > 12 ||
    d < 1 ||
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  )
    throw new Error("Invalid date");
  return date.toISOString().slice(0, 10);
}

/**
 * RFC4180 quoting, including embedded CRLF; malformed records are never
 * silently discarded.
 */
export function parseNetflixCsv(
  csv: string,
  order: DateOrder,
): { rows: NetflixRow[]; errors: { line: number; message: string }[] } {
  if (csv.length > 10_000_000)
    throw new Error("The CSV exceeds the 10 MB limit.");
  const text = csv.replace(/^\uFEFF/, "");
  const records: string[][] = [];
  let fields: string[] = [],
    field = "",
    quoted = false,
    closed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else field += c;
    } else if (c === "," || c === "\n" || c === "\r") {
      fields.push(field);
      field = "";
      closed = false;
      if (c !== ",") {
        records.push(fields);
        fields = [];
        if (c === "\r" && text[i + 1] === "\n") i++;
      }
    } else if (c === '"' && field === "" && !closed) quoted = true;
    else if (closed || c === '"') throw new Error("Malformed CSV quoting.");
    else field += c;
  }
  if (quoted) throw new Error("The CSV has an unclosed quoted field.");
  if (field || fields.length || closed) records.push([...fields, field]);
  const header = records.shift()?.map((s) => s.trim().toLowerCase());
  if (
    header?.length !== 2 ||
    !header.includes("title") ||
    !header.includes("date")
  )
    throw new Error("Expected a Netflix CSV with Title and Date columns.");
  if (records.length > 20_000)
    throw new Error("Import at most 20,000 viewing records at a time.");
  const rows: NetflixRow[] = [],
    errors: { line: number; message: string }[] = [],
    ordinals = new Map<string, number>();
  records.forEach((fields, i) => {
    if (fields.length === 1 && !fields[0].trim()) return;
    try {
      if (fields.length !== 2 || !fields[header.indexOf("title")].trim())
        throw new Error("Missing title or extra columns");
      const title = fields[header.indexOf("title")].trim();
      const date = dateParts(fields[header.indexOf("date")], order);
      const key = JSON.stringify([title, date]);
      const ordinal = ordinals.get(key) ?? 0;
      ordinals.set(key, ordinal + 1);
      rows.push({ title, date, ordinal, line: i + 2 });
    } catch (e) {
      errors.push({
        line: i + 2,
        message: e instanceof Error ? e.message : "Invalid row",
      });
    }
  });
  return { rows, errors };
}

/**
 * RFC4122 UUIDv5, DNS namespace. The name includes schema + authenticated
 * account + selected Netflix profile.
 */
async function uuid5(name: string): Promise<string> {
  const ns = Uint8Array.from(
    "6ba7b8109dad11d180b400c04fd430c8"
      .match(/../g)!
      .map((h) => parseInt(h, 16)),
  );
  const input = new TextEncoder().encode(name),
    bytes = new Uint8Array(ns.length + input.length);
  bytes.set(ns);
  bytes.set(input, ns.length);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-1", bytes)).slice(
    0,
    16,
  );
  hash[6] = (hash[6] & 15) | 80;
  hash[8] = (hash[8] & 63) | 128;
  const h = Array.from(hash)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return (
    `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}` +
    `-${h.slice(16, 20)}-${h.slice(20)}`
  );
}
export function importRowId(
  row: NetflixRow,
  options: Pick<ImportOptions, "account" | "profile">,
): Promise<string> {
  if (!options.account || !options.profile.trim())
    throw new Error("Choose the Netflix profile this file belongs to.");
  return uuid5(
    JSON.stringify([
      "savi:netflix-import:v1",
      options.account,
      options.profile.trim().normalize("NFKC"),
      row.title,
      row.date,
      row.ordinal,
    ]),
  );
}

/**
 * A storage anchor only. Every chunk uses the same instant and source calendar
 * date. Never chart it by hour.
 */
export function importAnchor(
  date: string,
  timeZone: string,
): { at: number; offset: number } {
  const desired = Date.parse(`${date}T20:00:00Z`);
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  let at = desired;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(
      fmt.formatToParts(at).map((p) => [p.type, p.value]),
    );
    const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
    at += desired - local;
  }
  return { at, offset: (desired - at) / 60_000 };
}
export async function buildImportedSessions(
  row: NetflixRow,
  identity: MediaIdentity,
  options: ImportOptions,
): Promise<EngagementSessionPayload[]> {
  if (
    !identity.runtimeMinutes ||
    identity.runtimeMinutes < 1 ||
    identity.runtimeMinutes > 1440 ||
    !Number.isFinite(identity.runtimeMinutes)
  )
    throw new Error("Enter a runtime between 1 and 1440 minutes.");
  if (row.date > localDayOf(options.now, options.timeZone))
    throw new Error("A viewing date cannot be in the future.");
  const recordId = await importRowId(row, options),
    { at, offset } = importAnchor(row.date, options.timeZone);
  const suffix =
    identity.mediaType === "movie"
      ? `${identity.tmdbId}`
      : `${identity.tmdbId}:S${identity.season}E${identity.episode}`;
  const source = `import:netflix:${suffix}:${row.date}:${recordId}`;
  const sessions: EngagementSessionPayload[] = [];
  for (
    let remaining = Math.round(identity.runtimeMinutes * 60_000), chunk = 0;
    remaining > 0;
    chunk++
  ) {
    const engagedMs = Math.min(300_000, remaining);
    sessions.push({
      id: await uuid5(`${recordId}:${chunk}`),
      kind: "watch",
      lang: options.lang,
      source,
      engagedMs,
      startedAtMs: at,
      endedAtMs: at + engagedMs,
      tzOffsetMin: offset,
      createdAtMs: options.now,
    });
    remaining -= engagedMs;
  }
  return sessions;
}
export async function classifyImport(
  row: NetflixRow,
  identity: MediaIdentity | null,
  history: EngagementSessionPayload[],
  captureMap: Record<string, MediaIdentity>,
  options: ImportOptions,
  pending?: ReadonlySet<string>,
): Promise<ImportStatus> {
  const id = await importRowId(row, options);
  // A previously accepted record keeps its immutable original interpretation.
  const prior = history.filter((s) => s.source?.endsWith(`:${id}`));
  if (prior.length) return "already-imported";
  if (pending?.has(`netflix:${id}`)) return "queued";
  if (row.date > localDayOf(options.now, options.timeZone))
    return "future-date";
  if (!identity) return "needs-match";
  if (
    !Number.isFinite(identity.runtimeMinutes) ||
    !identity.runtimeMinutes ||
    identity.runtimeMinutes < 1 ||
    identity.runtimeMinutes > 1440
  )
    return "needs-runtime";
  let unknownCapture = false;
  for (const s of history) {
    if (s.kind !== "watch" && s.kind !== "listen") continue;
    if (!s.source?.startsWith("watch:") && !s.source?.startsWith("listen:"))
      continue;
    const day = localDayOf(s.startedAtMs, options.timeZone);
    if (Math.abs(Date.parse(day) - Date.parse(row.date)) > DAY) continue;
    const source = s.source.replace(/^(?:watch|listen):/, "");
    const match = captureMap[source];
    if (match && mediaKey(match) === mediaKey(identity)) {
      if (day === row.date) return "already-captured";
      unknownCapture = true;
    }
    if (!match) unknownCapture = true;
  }
  return unknownCapture ? "needs-capture-match" : "ready";
}
