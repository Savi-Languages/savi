import { describe, expect, it } from "vitest";
import type { ApiClient } from "../api";
import { cloudLlm } from "./llm";

/** An ApiClient that records what `aiChat` was asked. */
function client() {
  const bodies: Record<string, unknown>[] = [];
  const fake = {
    aiChat: async (body: Record<string, unknown>) => {
      bodies.push(body);
      return { text: "ok", provider: "fake", model: "fake", truncated: false };
    },
  } as unknown as ApiClient;
  return { fake, bodies };
}

describe("cloudLlm", () => {
  it(
    "sends the scene's model choice on every call, and nothing when there " +
      "is none",
    async () => {
      // The cloud does not know a scene call from any other; this is how the
      // scene keeps its own model.
      const { fake, bodies } = client();
      await cloudLlm(fake, { anthropic: "claude-sonnet-5" }).complete({
        messages: [],
        label: "orchestrator",
      });
      expect(bodies[0].model).toEqual({ anthropic: "claude-sonnet-5" });
      await cloudLlm(fake).complete({ messages: [], label: "orchestrator" });
      expect("model" in bodies[1]).toBe(false);
    },
  );
});
