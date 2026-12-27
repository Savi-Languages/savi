import { configureReadingTranscription } from "@ui/lib/readingImportMedia";
import { nativeTranscription } from "./nativeTranscription";
configureReadingTranscription(nativeTranscription);
import { configureAnkiFileExport } from "@ui/lib/ankiFileExport";
import { nativeAnkiExport } from "./nativeAnkiExport";
configureAnkiFileExport(nativeAnkiExport);
import { configureFileExport } from "../../../packages/ui/src/lib/fileExport";
import { nativeFileExport } from "./nativeFileExport";
import { configureSpeechHost } from "../../../packages/ui/src/lib/speech";
import { nativeSpeech } from "./nativeSpeech";
configureFileExport(nativeFileExport);
configureSpeechHost(nativeSpeech);
// QA-only reuse of the reading task's original local fixture and real views.
import { configurePlaybackElement } from "@ui/lib/playbackElement";
import { configureReadingAudioStorage } from "@ui/lib/readingRepository";
import { nativeAudio } from "./nativeAudio";
import { mobileReadingAudioStorage } from "./readingAudioStorage";
import { api } from "@ui/lib/instances";
import { cachedNativeFetch } from "./nativeFetch";
import "./style.css";
configurePlaybackElement(nativeAudio);
configureReadingAudioStorage(mobileReadingAudioStorage);
const { installNativeBack } = await import("./nativeBack");
void installNativeBack();
const { sampleFetch } = await import("../../web/qa/reading");
if (new URLSearchParams(location.search).has("nativeReadingCache"))
  api.setFetchFn(cachedNativeFetch(sampleFetch));
export {};
