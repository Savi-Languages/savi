import { nativeSpeech } from "./nativeSpeech";
import { registerPlugin, Capacitor } from "@capacitor/core";
import { materializeAudio } from "./materializeAudio";
import { nativeAudio } from "./nativeAudio";
import { Filesystem } from "@capacitor/filesystem";
export async function testBlob(setBlobStatus: (status: string) => void) {
  const blob = await (await fetch("/qa-audio.m4a")).blob();
  const url = URL.createObjectURL(blob);
  const element = nativeAudio(url, { startMs: 2000, endMs: 5000 });
  const cleanup = () => {
    (element as any).dispose?.();
    URL.revokeObjectURL(url);
  };
  element.addEventListener("loadedmetadata", () => void element.play(), {
    once: true,
  });
  element.addEventListener(
    "ended",
    () => {
      setBlobStatus("PASS: imported audio decoded and clipped");
      cleanup();
    },
    { once: true },
  );
  element.addEventListener(
    "error",
    () => {
      setBlobStatus("FAIL: imported audio: " + (element as any).diagnostic);
      cleanup();
    },
    { once: true },
  );
  element.load();
}

export async function testRecap(setBlobStatus: (status: string) => void) {
  setBlobStatus("Building native recap…");
  const blob = await (await fetch("/qa-fragmented-audio.m4a")).blob();
  const blobUrl = URL.createObjectURL(blob);
  let materialized: Awaited<ReturnType<typeof materializeAudio>> | undefined;
  let resultUrl: string | undefined;
  let player: HTMLAudioElement | undefined;
  try {
    materialized = await materializeAudio(blobUrl);
    const plugin = registerPlugin<{
      buildReel(options: unknown): Promise<{ url: string }>;
    }>("SaviMedia");
    const result = await plugin.buildReel({
      url: materialized.url,
      segments: [
        { startMs: 12500, endMs: 14500 },
        { silenceMs: 400 },
        { startMs: 12500, endMs: 14500 },
      ],
    });
    resultUrl = result.url;
    player = nativeAudio(Capacitor.convertFileSrc(result.url));
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error("Recap timed out")), 15000);
      player!.addEventListener(
        "loadedmetadata",
        () => {
          if (Math.abs(player!.duration - 4.4) > 0.12) {
            clearTimeout(timeout);
            reject(Error("Recap duration " + player!.duration));
            return;
          }
          void player!.play().catch(reject);
        },
        { once: true },
      );
      player!.addEventListener(
        "ended",
        () => {
          clearTimeout(timeout);
          resolve();
        },
        { once: true },
      );
      player!.addEventListener(
        "error",
        () => {
          clearTimeout(timeout);
          reject(Error("Recap decode"));
        },
        { once: true },
      );
      player!.load();
    });
    setBlobStatus("PASS: native recap exported and played");
  } catch (e) {
    setBlobStatus("FAIL: " + String(e));
  } finally {
    (player as any)?.dispose?.();
    await materialized?.dispose();
    URL.revokeObjectURL(blobUrl);
    if (resultUrl)
      await Filesystem.deleteFile({ path: resultUrl }).catch(() => {
        // Temporary file cleanup must preserve the playback test result.
      });
  }
}

export async function testRemote(setBlobStatus: (status: string) => void) {
  setBlobStatus("Checking native line controls…");
  const audio = nativeAudio(
    new URL("/qa-audio.m4a", location.href).href,
  ) as HTMLAudioElement & {
    id: string;
    setMediaInfo: (info: unknown) => void;
  };
  const plugin = registerPlugin<{
    next(o: { id: string }): Promise<void>;
    previous(o: { id: string }): Promise<void>;
  }>("SaviPlayback");
  const wait = async (position: number) => {
    // Setters update optimistically; let the native decoder finish its seek.
    await new Promise((r) => setTimeout(r, 200));
    for (let n = 0; n < 80; n++) {
      if (audio.readyState && Math.abs(audio.currentTime - position) < 0.15)
        return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error("Expected " + position + ", got " + audio.currentTime);
  };
  try {
    audio.setMediaInfo({
      title: "QA line navigation",
      lineStartsMs: [1000, 3000, 7000],
    });
    audio.load();
    await wait(0);
    audio.currentTime = 1;
    await wait(1);
    await plugin.next({ id: audio.id });
    await wait(3);
    audio.currentTime = 3.3;
    await wait(3.3);
    await plugin.previous({ id: audio.id });
    await wait(1);
    audio.currentTime = 6;
    await wait(6);
    await plugin.previous({ id: audio.id });
    await wait(3);
    setBlobStatus("PASS: native line controls and seeking");
  } catch (error) {
    setBlobStatus("FAIL: " + String(error));
  } finally {
    (audio as any).dispose?.();
  }
}
export async function testSpeech(setBlobStatus: (status: string) => void) {
  setBlobStatus("Checking installed speech…");
  const plugin = registerPlugin<{
    voices(): Promise<{ voices: { lang: string }[] }>;
  }>("SaviSpeech");
  try {
    const result = await plugin.voices();
    const voice = result.voices.find((v) => v.lang.startsWith("en"));
    if (!voice) {
      setBlobStatus("UNAVAILABLE: no installed English voice");
      return;
    }
    let starts = 0;
    await nativeSpeech.speak("Savi native speech test.", voice.lang, () => {
      starts++;
    });
    if (starts !== 1) throw Error("Expected one native speech start");
    const missing = await nativeSpeech
      .speak("Test", "zxx", () => {
        starts++;
      })
      .then(
        () => false,
        () => true,
      );
    if (!missing || starts !== 1) throw Error("Invalid missing-voice start");
    setBlobStatus("PASS: native installed voice spoken");
  } catch (error) {
    setBlobStatus("FAIL: " + String(error));
  }
}
export async function testFragmented(setBlobStatus: (status: string) => void) {
  setBlobStatus("Checking fragmented capture…");
  const blob = await (await fetch("/qa-fragmented-audio.m4a")).blob();
  const url = URL.createObjectURL(blob);
  const element = nativeAudio(url, { startMs: 12500, endMs: 14500 });
  let started = false,
    phase = 0;
  const cleanup = () => {
    (element as any).dispose?.();
    URL.revokeObjectURL(url);
  };
  element.addEventListener(
    "loadedmetadata",
    () => {
      if (
        Math.abs(element.duration - 30.26) > 0.1 ||
        Math.abs(element.currentTime - 12.5) > 0.05
      ) {
        setBlobStatus("FAIL: fragmented capture duration or seek");
        cleanup();
        return;
      }
      started = true;
      void element.play().catch(() => {
        setBlobStatus("FAIL: fragmented capture play");
        cleanup();
      });
    },
    { once: true },
  );
  element.addEventListener("ended", () => {
    const boundary = phase === 0 ? 14.5 : 23.5;
    if (
      !started ||
      element.currentTime < boundary ||
      element.currentTime > boundary + 0.2
    ) {
      setBlobStatus("FAIL: fragmented capture boundary");
      cleanup();
      return;
    }
    if (phase++ === 0) {
      (element as any).setPlaybackBoundary(23500);
      element.currentTime = 21.5;
      void element.play().catch(() => {
        setBlobStatus("FAIL: fragmented capture replay");
        cleanup();
      });
    } else {
      setBlobStatus("PASS: fragmented capture decoded, sought and clipped");
      cleanup();
    }
  });
  element.addEventListener(
    "error",
    () => {
      setBlobStatus("FAIL: fragmented capture: " + (element as any).diagnostic);
      cleanup();
    },
    { once: true },
  );
  element.load();
}
