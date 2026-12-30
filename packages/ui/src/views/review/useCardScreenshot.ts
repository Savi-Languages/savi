import { useEffect, useState } from "react";
import { watchReviewRequest } from "../../lib/watchReview";

export function useCardScreenshot(id: string, enabled: boolean) {
  const [screenshot, setScreenshot] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setScreenshot(null);
    if (enabled)
      void watchReviewRequest<{ dataUrl?: string }>(
        `/${encodeURIComponent(id)}/screenshot`,
      )
        .then((r) => {
          if (
            alive &&
            typeof r.dataUrl === "string" &&
            r.dataUrl.length <= 240000 &&
            /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(r.dataUrl)
          )
            setScreenshot(r.dataUrl);
        })
        .catch(() => {
          // A missing optional image must leave the text card usable.
        });
    return () => {
      alive = false;
    };
  }, [id, enabled]);
  return screenshot;
}
