import { useCallback, useEffect, useRef, useState } from "react";
import { inPrecedenceOrder, isAiProvider } from "./aiProviders";
import { api } from "./instances";
import { type SaviError, toSaviError } from "./saviError";
import type { UserApiKey } from "./types";

export function useProviderKeys(kind: "ai" | "subtitle") {
  const [keys, setKeys] = useState<UserApiKey[] | null>(null);
  const [error, setError] = useState<SaviError | null>(null);
  const request = useRef(0);
  const reload = useCallback(() => {
    const attempt = ++request.current;
    setError(null);
    void api
      .listApiKeys(kind === "subtitle" ? "opensubtitles" : undefined)
      .then(({ keys }) => {
        if (request.current !== attempt) return;
        setKeys(
          kind === "ai"
            ? inPrecedenceOrder(
                keys.filter((key) => isAiProvider(key.provider)),
              )
            : keys,
        );
      })
      .catch((e) => {
        if (request.current === attempt)
          setError(
            toSaviError(e, {
              component: "ui.providerKeys",
              code: "load_failed",
            }),
          );
      });
  }, [kind]);
  useEffect(() => {
    reload();
    return () => {
      request.current++;
    };
  }, [reload]);
  return { keys, error, reload };
}
