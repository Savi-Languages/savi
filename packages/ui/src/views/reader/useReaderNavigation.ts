import { useEffect, useRef } from "react";
import type { ReadingDocument } from "../../lib/reading";
import type { ReaderAudio } from "./useReaderAudio";
import type { ReaderViewport } from "./useReaderViewport";

export type SavedEncounter = { index: number; text: string; listen: boolean };

export function useReaderNavigation({
  doc,
  encounter,
  audioSource: { url, status },
  viewport: { jump, followingAudio },
  listen,
  setListen,
  setNotice,
}: {
  doc: Pick<ReadingDocument, "sentences">;
  encounter?: SavedEncounter;
  audioSource: Pick<ReaderAudio, "url" | "status">;
  viewport: Pick<ReaderViewport, "jump" | "followingAudio">;
  listen: boolean;
  setListen: (listen: boolean) => void;
  setNotice: (message: string) => void;
}) {
  const openedEncounter = useRef(false);
  useEffect(() => {
    if (!encounter || openedEncounter.current) return;
    const { index, text, listen: requested } = encounter;
    const sentence = doc.sentences[index];
    if (!sentence || sentence.text !== text) {
      openedEncounter.current = true;
      setNotice("The saved line has changed. Showing your last position.");
      return;
    }
    if (requested && !url && !status) return;
    openedEncounter.current = true;
    const timed = requested && !!url && sentence.startMs !== undefined;
    // A saved encounter previews the line without replacing the checkpoint.
    jump(index, timed, false);
    setListen(timed);
    if (requested && !timed)
      setNotice("Audio unavailable. Showing the saved line.");
  }, [encounter, doc, url, status]);

  return function choosePassage(index: number, resume?: boolean) {
    const timed = doc.sentences[index]?.startMs !== undefined;
    if (listen && (resume || !timed)) setListen(false);
    jump(index, !resume && (listen || followingAudio) && timed);
  };
}
