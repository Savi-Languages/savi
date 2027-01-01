import { invoke } from "@tauri-apps/api/core";
import type { SpeechModelClient } from "@savi/ui";

export const speechModel: SpeechModelClient = (action) =>
  invoke("manage_speech_model", { action });

// The old "yes" preference belongs to the original local file. Installing
// a new managed model must never turn that previous choice into capture.
export async function applyListening(
  enabled: boolean,
  restore?: string,
): Promise<string> {
  let choice = "no";
  let installId: string | undefined;
  if (enabled) {
    const info = await speechModel("status");
    const { state } = info;
    if (state === "external") choice = "yes";
    if (state === "installed" && info.installId) {
      installId = info.installId;
      choice = "managed:" + installId;
    }
    if (restore !== undefined && restore !== choice) choice = "no";
    if (choice === "no" && restore === undefined)
      throw new Error("Speech model unavailable");
  }
  await invoke<void>("set_background_listening", {
    enabled: choice !== "no",
    ...(choice !== "no" && installId ? { installId } : {}),
  });
  return choice;
}
