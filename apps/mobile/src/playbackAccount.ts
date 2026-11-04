import { Capacitor, registerPlugin } from "@capacitor/core";

const playback = registerPlugin<{
  selectOwner(options: { owner: string }): Promise<void>;
}>("SaviPlayback");

/** Persist the authorized account for Android's cold system-media callbacks.
 * Backgrounding/remounting must not clear it; sign-out must. */
export async function selectPlaybackAccount(owner: string): Promise<void> {
  if (Capacitor.getPlatform() === "android")
    await playback.selectOwner({ owner });
}
