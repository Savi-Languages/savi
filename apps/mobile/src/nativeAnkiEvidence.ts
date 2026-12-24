import { Capacitor, registerPlugin } from "@capacitor/core";
import { api } from "../../../packages/ui/src/lib/instances";
import type { AnkiKnowledgeReader } from "@ui/lib/ankiKnowledge";
import type { EvidenceNote } from "@ui/lib/ankiKnowledgeSnapshot";
import type { EpisodeStudy } from "../../../packages/ui/src/lib/episodeStudy";
import { analyzeAnkiEvidence } from "./ankiEvidence";
import { requestAnkiCollection } from "./ankiImportRequest";
const platform = Capacitor.getPlatform();
export const ankiDroid = registerPlugin<{
  read(): Promise<{ notes: EvidenceNote[]; observedAtMs: number }>;
}>("SaviAnki");
export const nativeAnkiEvidence: AnkiKnowledgeReader | null = [
  "android",
  "ios",
].includes(platform)
  ? {
      description:
        platform === "ios"
          ? "Tap Refresh Anki evidence to choose a full AnkiMobile " +
            "collection export. Preview it on this device before analyzing " +
            "study text and syncing compact evidence."
          : "Tap Refresh Anki evidence to read AnkiDroid. Cleaned study " +
            "text is analyzed online; only compact study evidence is saved. " +
            "Cards and scheduling stay unchanged.",
      async read(lang) {
        if (lang !== "ja")
          throw Error("Anki evidence currently supports Japanese only");
        const token = api.token;
        const check = () => {
          if (!token || api.token !== token)
            throw Error("Account changed. Refresh Anki evidence again.");
        };
        check();
        const source =
          platform === "android"
            ? await ankiDroid.read()
            : await requestAnkiCollection(token!);
        check();
        const result = await analyzeAnkiEvidence(
          source.notes,
          source.observedAtMs,
          async (lines) => {
            check();
            const result = await api.postJson<EpisodeStudy>(
              "/v2/study/episode",
              { episodeId: "anki-evidence", lang, lines },
            );
            check();
            return result.annotated;
          },
        );
        check();
        return result;
      },
    }
  : null;
