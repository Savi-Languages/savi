// QA is compiled out of ordinary builds; no runtime switch bypasses auth.
if (import.meta.env.VITE_SAVI_MOBILE_QA === "1") {
  if (import.meta.env.VITE_SAVI_MOBILE_REVIEW_QA === "1")
    await import("./qaReviewPipeline");
  else if (new URLSearchParams(location.search).has("statsQA"))
    await import("./qaStats");
  else if (new URLSearchParams(location.search).has("downloadsQA"))
    await import("./qaDownloads");
  else if (new URLSearchParams(location.search).has("readingQA"))
    await import("./qaReading");
  else await import("./qa");
} else {
  await import("./app");
}
export {};
