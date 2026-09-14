import {configureAnkiFileExport} from '../../../packages/ui/src/lib/ankiFileExport';
import {nativeAnkiExport} from './nativeAnkiExport';
configureAnkiFileExport(nativeAnkiExport);
import {configureFileExport} from '../../../packages/ui/src/lib/fileExport';
import {nativeFileExport} from './nativeFileExport';
import {configureSpeechHost} from '../../../packages/ui/src/lib/speech';
import {nativeSpeech} from './nativeSpeech';
configureFileExport(nativeFileExport);configureSpeechHost(nativeSpeech);
// QA-only reuse of the reading task's original local fixture and real views.
import { configurePlaybackElement } from "../../../packages/ui/src/lib/playbackElement";
import { nativeAudio } from "./nativeAudio";
import "./style.css";
configurePlaybackElement(nativeAudio);
const { installNativeBack } = await import("./nativeBack");
void installNativeBack();
await import("../../web/qa/reading");
export {};
