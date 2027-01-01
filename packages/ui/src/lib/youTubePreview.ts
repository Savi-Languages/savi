// Only a browser host can opt into an external player. Never infer this
// capability from a URL protocol or enable a native web view by default.
let enabled = false;
export function configureYouTubePreview(allow: boolean) {
  enabled = allow;
}
export function youTubePreviewEnabled() {
  return enabled;
}

export function youTubeLinks(link: string, startMs: number) {
  const id =
    /^https:\/\/(?:(?:www\.)?youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{11})$/;
  const match = id.exec(link);
  const videoId = match?.[1];
  if (!videoId || !Number.isSafeInteger(startMs) || startMs < 0) return;
  const start = Math.floor(startMs / 1000);
  const embed = "https://www.youtube-nocookie.com/embed/" + videoId;
  const watch = "https://www.youtube.com/watch?v=" + videoId;
  return {
    embed: embed + "?playsinline=1" + (start ? "&start=" + start : ""),
    watch: watch + (start ? "&t=" + start + "s" : ""),
  };
}
