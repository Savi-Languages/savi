// QA-only reuse of the reading task's original local fixture and real views.
import { configurePlaybackElement } from "../../../packages/ui/src/lib/playbackElement";
import { nativeAudio } from "./nativeAudio";
import "./style.css";
configurePlaybackElement(nativeAudio);
const { installNativeBack } = await import("./nativeBack");
void installNativeBack();
await import("../../web/qa/reading");
export {};
