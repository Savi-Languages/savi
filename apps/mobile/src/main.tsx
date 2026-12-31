// QA is compiled out of ordinary builds; no runtime switch bypasses auth.
if (import.meta.env.VITE_SAVI_MOBILE_QA === "1") {
  if (new URLSearchParams(location.search).has("statsQA"))
    await import("./qaStats");
  else if (new URLSearchParams(location.search).has("downloadsQA"))
    await import("./qaDownloads");
  else {
    // Both the launch fixture and its reading host use a synthetic inbox.
    // A cold share can arrive before navigating to the reading screen.
    const { listenForShares } = await import("./nativeInbox");
    listenForShares("dev:reading-qa");
    if (new URLSearchParams(location.search).has("readingQA"))
      await import("./qaReading");
    else await import("./qa");
  }
} else {
  await import("./app");
}
export {};
