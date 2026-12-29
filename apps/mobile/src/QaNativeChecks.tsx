import modernAnkiCollectionUrl from "../qa/fixtures/anki-modern.colpkg?url";
import { ankiDroid } from "./nativeAnkiEvidence";
import {
  refreshAnkiKnowledge,
  resetAnkiKnowledgeStatus,
} from "@ui/lib/ankiKnowledge";
import { captureAvailable } from "./nativeCapture";
import { nativeTranscription } from "./nativeTranscription";
import { nativeAnkiExport } from "./nativeAnkiExport";
import { nativeFileExport } from "./nativeFileExport";
import { useState, useEffect } from "react";
import { Capacitor } from "@capacitor/core";
import { nativeAudio } from "./nativeAudio";
import { sessionStorage } from "./sessionStorage";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { FileTransfer } from "@capacitor/file-transfer";
import { setAppLang } from "../../../packages/ui/src/lib/appLang";
import { CaptureChecks } from "./QaCaptureChecks";
import { mobileAnkiFixture } from "./qaReviewFixture";
import {
  testBlob,
  testRecap,
  testRemote,
  testSpeech,
  testFragmented,
} from "./qaNativeAudioChecks";
import type { MobileQaFixture } from "./qaReviewFixture";
export function NativeChecks({ base }: Pick<MobileQaFixture, "base">) {
  const [speechModelId, setSpeechModelId] = useState("native-tiny");
  const [speechLang, setSpeechLang] = useState<"en" | "ja">("en");
  // Japanese fixture is 3.716s; leave a small margin for decoder rounding.
  const speechClipEndMs = speechLang === "ja" ? 3700 : 10000;
  const [status, setStatus] = useState("");
  const [blobStatus, setBlobStatus] = useState("");

  const [audio] = useState(() =>
    nativeAudio(new URL("/qa-audio.m4a", location.href).href, {
      startMs: 2000,
      endMs: 5000,
    }),
  );
  const [position, setPosition] = useState(0);
  const [backgroundAudio] = useState(() =>
    nativeAudio(new URL("/qa-audio.m4a", location.href).href, {
      startMs: 0,
      endMs: 30000,
      resumeOwner: "mobile-qa",
      resumeEpisodeId: "native-background-sleep",
    }),
  );
  const [backgroundPosition, setBackgroundPosition] = useState(0);
  useEffect(() => {
    const update = () => setBackgroundPosition(backgroundAudio.currentTime);
    backgroundAudio.addEventListener("timeupdate", update);
    return () => {
      (backgroundAudio as any).dispose?.();
    };
  }, [backgroundAudio]);
  useEffect(() => {
    const update = () => setPosition(audio.currentTime);
    audio.addEventListener("timeupdate", update);
    return () => {
      audio.removeEventListener("timeupdate", update);
      (audio as any).dispose?.();
    };
  }, [audio]);
  async function playNative() {
    audio.addEventListener("loadedmetadata", () => void audio.play(), {
      once: true,
    });
    audio.load();
  }
  async function check() {
    try {
      await sessionStorage.setItem("qa-probe", "synthetic-session");
      if ((await sessionStorage.getItem("qa-probe")) !== "synthetic-session")
        throw Error("Credential round trip");
      await sessionStorage.removeItem("qa-probe");
      if ((await sessionStorage.getItem("qa-probe")) !== null)
        throw Error("Credential removal");
      await Filesystem.writeFile({
        path: "qa-probe.txt",
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
        data: "synthetic-file",
      });
      const read = await Filesystem.readFile({
        path: "qa-probe.txt",
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
      });
      if (read.data !== "synthetic-file") throw Error("Native file round trip");
      await Filesystem.deleteFile({
        path: "qa-probe.txt",
        directory: Directory.Cache,
      });
      const url = import.meta.env.VITE_SAVI_API_URL + "/v2/health";
      const r = await fetch(url);
      if (!r.ok) throw Error("Native HTTPS");
      const target = await Filesystem.getUri({
        path: "qa-transfer.json",
        directory: Directory.Cache,
      });
      await FileTransfer.downloadFile({
        url,
        path: target.uri,
      });
      const saved = await Filesystem.readFile({
        path: target.uri,
        encoding: Encoding.UTF8,
      });
      if (String(saved.data).trim() !== "ok")
        throw Error("Native file transfer returned unexpected bytes");
      await Filesystem.deleteFile({ path: target.uri });
      setStatus("PASS: secure storage, native files, HTTPS");
    } catch (e) {
      setStatus("FAIL: " + String(e));
    }
  }
  return (
    <div className="p-3 space-y-3 native-checks">
      <h1>Native verification</h1>
      <label className="block">
        QA speech model
        <select
          className="block min-h-11 w-full"
          value={speechModelId}
          onChange={(e) => setSpeechModelId(e.target.value)}
        >
          {nativeTranscription.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        QA speech language
        <select
          className="block min-h-11 w-full"
          value={speechLang}
          onChange={(e) => setSpeechLang(e.target.value as "en" | "ja")}
        >
          <option value="en">English</option>
          <option value="ja">Japanese</option>
        </select>
      </label>
      <button
        onClick={() =>
          void (async () => {
            const blob = await (await fetch(modernAnkiCollectionUrl)).blob();
            await nativeFileExport({
              filename: "Savi-QA-collection.colpkg",
              mime: "application/octet-stream",
              blob,
            });
          })().catch((e) => setBlobStatus(String(e)))
        }
      >
        Save Anki collection QA fixture
      </button>
      {Capacitor.getPlatform() === "ios" && (
        <button
          onClick={() =>
            void (async () => {
              resetAnkiKnowledgeStatus();
              const status = await refreshAnkiKnowledge("ja", { force: true });
              if (status.state !== "ready")
                throw Error(status.note ?? "Import failed");
              setBlobStatus(
                `PASS: ${status.entries} imported Anki evidence entries ` +
                  `saved only to QA memory`,
              );
            })().catch((e) => setBlobStatus(String(e)))
          }
        >
          Import Anki evidence
        </button>
      )}
      {captureAvailable && <CaptureChecks />}
      <button
        onClick={() => {
          location.href = "/?readingQA=1&expression=1&studyOffline=1";
        }}
      >
        Open offline dictionary QA
      </button>
      <button onClick={() => void testBlob(setBlobStatus)}>
        Test imported audio
      </button>
      <button onClick={() => void testFragmented(setBlobStatus)}>
        Test fragmented capture
      </button>
      <button onClick={() => void testRecap(setBlobStatus)}>
        Test native recap export
      </button>
      {Capacitor.getPlatform() === "android" && (
        <>
          <button
            onClick={() =>
              void (async () => {
                setBlobStatus("Reading isolated AnkiDroid QA collection…");
                const before = await ankiDroid.read();
                resetAnkiKnowledgeStatus();
                const status = await refreshAnkiKnowledge("ja", {
                  force: true,
                });
                if (status.state !== "ready")
                  throw Error(status.note ?? "Anki evidence refresh failed");
                const after = await ankiDroid.read();
                if (
                  JSON.stringify(before.notes) !== JSON.stringify(after.notes)
                )
                  throw Error("Anki collection changed during the read");
                const cards = before.notes.flatMap((n) => n.cards);
                if (
                  !mobileAnkiFixture.snapshot?.entries.length ||
                  !cards.length
                )
                  throw Error("Isolated Japanese Anki QA fixture is missing");
                setBlobStatus(
                  `PASS: AnkiDroid ${before.notes.length} notes, ` +
                    `${cards.length} cards unchanged; ` +
                    `${mobileAnkiFixture.snapshot.entries.length} ` +
                    `evidence entries ` +
                    `saved only to QA memory`,
                );
              })().catch((e) => setBlobStatus("FAIL: " + String(e)))
            }
          >
            Test AnkiDroid evidence
          </button>
        </>
      )}
      <button
        onClick={() =>
          void nativeAnkiExport({
            key: "fixture-only",
            deck: "Savi QA",
            front: "秩序を守る。",
            back: "Keep order.",
            reading: "ちつじょ",
          }).catch((e) => setBlobStatus(String(e)))
        }
      >
        Test Anki deck export
      </button>
      <button
        onClick={() =>
          void (async () => {
            setBlobStatus("Transcribing original QA speech locally…");
            const { readingClip } =
              await import("../../../packages/ui/src/lib/readingLocalTools");
            const blob = await (
              await fetch(
                speechLang === "ja" ? "/qa-speech-ja.m4a" : "/qa-audio.m4a",
              )
            ).blob();
            const data = await readingClip(blob, 0, speechClipEndMs);
            await Filesystem.writeFile({
              path: "transcription-qa.wav",
              directory: Directory.Cache,
              data,
            });
            const file = new File(
              [Uint8Array.from(atob(data), (c) => c.charCodeAt(0))],
              "original-speech.wav",
              { type: "audio/wav" },
            );
            const result = await nativeTranscription.transcribe(
              file,
              speechLang,
              speechModelId,
              setBlobStatus,
              new AbortController().signal,
            );
            setBlobStatus(
              "Local transcript: [" +
                speechModelId +
                "] [" +
                speechLang +
                "] " +
                result.sentences.map((s) => s.text).join(" "),
            );
          })().catch((e) => setBlobStatus(String(e)))
        }
      >
        Test on-device transcription
      </button>
      <button
        onClick={() =>
          void (async () => {
            const { ReadingRepository } =
              await import("../../../packages/ui/src/lib/readingRepository");
            const { readingClip } =
              await import("../../../packages/ui/src/lib/readingLocalTools");
            const data = await readingClip(
              await (
                await fetch(
                  speechLang === "ja" ? "/qa-speech-ja.m4a" : "/qa-audio.m4a",
                )
              ).blob(),
              0,
              speechClipEndMs,
            );
            const repository = new ReadingRepository(
              `${location.origin}|dev:reading-qa`,
            );
            await repository.cache.put(
              `account:${repository.scope}:import-draft`,
              {
                text: null,
                audio: {
                  name: `Original ${speechLang} speech.wav`,
                  type: "audio/wav",
                  bytes: Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
                    .buffer,
                },
                title: "Original speech transcription",
                author: "Savi QA",
                model: speechModelId,
                align: false,
              },
            );
            setAppLang(speechLang);
            setBlobStatus(
              "Transcription import prepared. Open Reading, then Add a book.",
            );
          })().catch((e) => setBlobStatus(String(e)))
        }
      >
        Prepare transcription import
      </button>
      <button
        onClick={() =>
          void (async () => {
            const blob = await (await fetch("/qa-audio.m4a")).blob();
            const controller = new AbortController();
            let timer: ReturnType<typeof setTimeout> | undefined;
            let inferenceStart = 0;
            try {
              await nativeTranscription.transcribe(
                new File([blob], "cancel-original.m4a", { type: blob.type }),
                "en",
                speechModelId,
                (status) => {
                  setBlobStatus(status);
                  if (status.startsWith("Transcribing on this device")) {
                    inferenceStart = performance.now();
                    timer = setTimeout(() => controller.abort(), 250);
                  }
                },
                controller.signal,
              );
              throw Error(
                "Inference finished before cancellation was exercised",
              );
            } catch (error) {
              if (
                !controller.signal.aborted ||
                !inferenceStart ||
                performance.now() - inferenceStart > 10000
              )
                throw error;
              setBlobStatus("PASS: native transcription cancelled");
            } finally {
              if (timer) clearTimeout(timer);
            }
          })().catch((e) => setBlobStatus(String(e)))
        }
      >
        Test native transcription cancellation
      </button>
      <button onClick={() => void testRemote(setBlobStatus)}>
        Test native line controls
      </button>
      <button onClick={() => void testSpeech(setBlobStatus)}>
        Test native speech
      </button>
      <button
        onClick={() =>
          void nativeFileExport({
            filename: "savi-qa-export.json",
            mime: "application/json",
            blob: new Blob(['{"fixture":true}'], { type: "application/json" }),
          }).catch((e) => setBlobStatus(String(e)))
        }
      >
        Test native export
      </button>
      <p role="status">{blobStatus}</p>
      <p>Isolated synthetic QA. No personal account activity.</p>
      <button onClick={() => void check()}>Run native checks</button>
      <p role="status">{status}</p>
      <button onClick={() => void playNative()}>Play native timed clip</button>
      <p aria-label={"Native position: " + position.toFixed(2)}>
        Native position: {position.toFixed(2)}
      </p>
      <button
        onClick={() => {
          backgroundAudio.addEventListener(
            "loadedmetadata",
            () => void backgroundAudio.play(),
            { once: true },
          );
          backgroundAudio.load();
        }}
      >
        Play background sample
      </button>
      <p aria-label={"Background position: " + backgroundPosition.toFixed(1)}>
        Background position: {backgroundPosition.toFixed(1)}
      </p>
      <button onClick={() => backgroundAudio.load()}>
        Load saved background sample
      </button>
      <button
        onClick={() => {
          (backgroundAudio as any).setPlaybackBoundary(12000);
          backgroundAudio.addEventListener(
            "loadedmetadata",
            () => void backgroundAudio.play(),
            { once: true },
          );
          backgroundAudio.load();
        }}
      >
        Play bounded background sample
      </button>
      <button
        onClick={() => {
          (backgroundAudio as any).setPlaybackBoundary(null);
          backgroundAudio.addEventListener(
            "loadedmetadata",
            () => {
              (backgroundAudio as any).setSleepDeadline(Date.now() + 10000);
              void backgroundAudio.play();
            },
            { once: true },
          );
          backgroundAudio.load();
        }}
      >
        Play sleep sample
      </button>
      <button onClick={() => backgroundAudio.pause()}>
        Pause background sample
      </button>
      <audio
        controls
        src="/qa-audio.m4a"
        onTimeUpdate={(e) => {
          if (e.currentTarget.currentTime > 2)
            setStatus("PASS: native media advanced beyond 2 seconds");
        }}
      />
      <button
        onClick={() => {
          localStorage.removeItem("native-qa-items");
          setAppLang(base.lang);
          location.reload();
        }}
      >
        Reset synthetic review
      </button>
    </div>
  );
}
