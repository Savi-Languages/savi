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

type PickerWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string;
  }) => Promise<FileSystemFileHandle>;
};

export function canChooseDestination() {
  return (
    !host &&
    typeof window !== "undefined" &&
    typeof (window as PickerWindow).showSaveFilePicker === "function"
  );
}

export async function saveToDevice(file: FileExport) {
  const browser = window as PickerWindow;
  if (!browser.showSaveFilePicker)
    throw Error("Choose Download a copy instead.");
  try {
    const handle = await browser.showSaveFilePicker({
      suggestedName: file.filename,
    });
    const stream = await handle.createWritable();
    try {
      await stream.write(file.blob);
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => undefined);
      throw error;
    }
    return true;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      return false;
    throw error;
  }
}
