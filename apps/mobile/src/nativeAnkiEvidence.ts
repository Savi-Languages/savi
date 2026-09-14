import { Capacitor, registerPlugin } from "@capacitor/core";
import { api } from "../../../packages/ui/src/lib/instances";
import type { AnkiKnowledgeReader } from "../../../packages/ui/src/lib/ankiKnowledge";
import type { EvidenceNote } from "../../../packages/ui/src/lib/ankiKnowledgeSnapshot";
import type { EpisodeStudy } from "../../../packages/ui/src/lib/episodeStudy";
import { analyzeAnkiEvidence } from "./ankiEvidence";
export const ankiDroid = registerPlugin<{
  read(): Promise<{ notes: EvidenceNote[]; observedAtMs: number }>;
}>("SaviAnki");
export const nativeAnkiEvidence: AnkiKnowledgeReader | null =
  Capacitor.getPlatform() === "android"
    ? {
        description:
          "Tap Refresh Anki evidence to read AnkiDroid. Cleaned study text is analyzed online; only compact study evidence is saved. Cards and scheduling stay unchanged.",
        async read(lang) {
          if (lang !== "ja")
            throw Error("Anki evidence currently supports Japanese only");
          const token = api.token;
          const check = () => {
            if (!token || api.token !== token)
              throw Error("Account changed. Refresh Anki evidence again.");
          };
          check();
          const source = await ankiDroid.read();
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
