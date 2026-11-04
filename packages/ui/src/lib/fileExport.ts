export interface FileExport {
  filename: string;
  mime: string;
  blob: Blob;
}
let host: ((file: FileExport) => Promise<void>) | null = null;
/** Hosts may present the OS save/share sheet. Ordinary browsers download. */
export function configureFileExport(next: typeof host): void {
  host = next;
}
export async function exportFile(file: FileExport): Promise<void> {
  if (host) return host(file);
  const url = URL.createObjectURL(file.blob),
    link = document.createElement("a");
  link.href = url;
  link.download = file.filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
