// The LLM port: the ONLY way `chat/` reaches a model.
//
// Everything downstream takes this as an argument rather than importing the
// ApiClient, which is what makes a whole scene playable in a unit test with no
// network. The adapter is four lines; the interface is the point.

import type { ApiClient } from "../api";
import type { AiChatMessage, AiUsage } from "../types";

export type LlmProfile = "fast" | "quality";

export interface LlmRequest {
  messages: AiChatMessage[];
  maxTokens?: number;
  profile?: LlmProfile;
  /** Free-text tag naming which prompt family this is ("planner",
   *  "character:maria"). Never sent to the model — it exists so a fake can
   *  script by role and so a latency test can assert the call graph. */
  label?: string;
}

export interface LlmReply {
  text: string;
  truncated: boolean;
  provider: string;
  model: string;
  usage?: AiUsage;
}

export interface LlmPort {
  complete(req: LlmRequest): Promise<LlmReply>;
}

/** The real port, over `POST /v2/ai/chat`.
 *
 *  `model` is the scene's own per-provider choice (`ChatSettings.model`),
 *  sent on every call this port makes. The cloud does not know a scene call
 *  from any other; this is how the scene keeps its own model. */
export function cloudLlm(
  client: ApiClient,
  model: Record<string, string> = {},
): LlmPort {
  return {
    async complete(req) {
      return client.aiChat({
        messages: req.messages,
        maxTokens: req.maxTokens,
        profile: req.profile ?? "fast",
        // Echoed back in a failure message, so a 502 says whether the SCENE
        // could not be planned or one character could not answer. Those look
        // identical otherwise, and they are very different problems.
        label: req.label,
        ...(Object.keys(model).length > 0 ? { model } : {}),
      });
    },
  };
}
