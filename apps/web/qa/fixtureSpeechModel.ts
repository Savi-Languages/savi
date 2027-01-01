import type { SpeechModelClient } from "@ui/views/BackgroundModel";

type Snapshot = Awaited<ReturnType<SpeechModelClient>>;
let state: Snapshot["state"] = "missing";
let finish: ((result: Snapshot) => void) | undefined;
let attempts = 0;

function snapshot(): Snapshot {
  return { state, bytes: 487601967, freeBytes: 1258291200 };
}

// Only the first download waits for cancellation. No network or model file.
export const fixtureSpeechModel: SpeechModelClient = async (action) => {
  const key = "qa.speechActions";
  sessionStorage.setItem(
    key,
    (sessionStorage.getItem(key) ?? "") + action + " ",
  );
  if (action === "install") {
    if (++attempts === 1) {
      state = "installing";
      return new Promise<Snapshot>((resolve) => {
        finish = resolve;
      });
    }
    state = "installed";
  } else if (action === "cancel") {
    state = "missing";
    finish?.(snapshot());
    finish = undefined;
  } else if (action === "remove") {
    state = "restart";
  }
  return snapshot();
};
