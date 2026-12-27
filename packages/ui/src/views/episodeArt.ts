import { episodeLabel } from "../lib/episodeDisplay";

export function episodeArt(
  episode: Parameters<typeof episodeLabel>[0],
  index = 0,
) {
  const sequence = /^S\d+E(\d{1,8})$/i.exec(episodeLabel(episode));
  const order = sequence ? Math.max(0, Number(sequence[1]) - 1) : index;
  return (["Harbor", "Train", "Market"] as const)[order % 3] ?? "Harbor";
}
