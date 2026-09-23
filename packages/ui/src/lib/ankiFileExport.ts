/** A deck file is prepared locally; only Anki can confirm it was imported. */
export interface AnkiFileCard {
  key: string;
  deck: string;
  front: string;
  back: string;
  reading?: string;
  audioBase64?: string;
}
type Host = (card: AnkiFileCard) => Promise<void>;
let host: Host | null = null;
export function configureAnkiFileExport(value: Host | null): void {
  host = value;
}
export function hasAnkiFileExport(): boolean {
  return host !== null;
}
export async function exportAnkiFile(card: AnkiFileCard): Promise<void> {
  if (!host) throw Error("Anki deck file export is unavailable.");
  await host(card);
}
