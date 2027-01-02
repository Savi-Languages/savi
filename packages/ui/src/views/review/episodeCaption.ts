import {
  episodeLabel,
  episodeNumbers,
  episodeSubtitle,
} from "../../lib/episodeDisplay";

// Keep the original recording name for search, sync and audio lookup.
export function episodeCaption(show: string, title: string, withShow = true) {
  if (!title || title === show) return show;
  const label = episodeLabel({ id: "", title, show });
  const { number, season, firstSeason } = episodeNumbers(label);
  const subtitle = number && episodeSubtitle(label, title);
  return [withShow && show, !firstSeason && season, number || label, subtitle]
    .filter(Boolean)
    .join(" · ");
}

// A saved title may be "Episode 10" or "S01E10". The server's substring
// search accepts both via their common number. Narrow each page locally
// so episode 100 or a number in the show name isn't mistaken for 10.
export function episodeSearch(text: string) {
  const query = text.normalize("NFKC");
  const season = /^season\s+(\d{1,3})\s*[·,]?\s*(.*)$/i.exec(query);
  const part = /^(?:episode|ep\.?)\s*(\d{1,4})$/i.exec(
    season ? season[2] : query,
  );
  if (!part) return;
  const number = Number(part[1]);
  return {
    needle: String(number),
    matches(show: string, title: string) {
      const label = episodeLabel({ id: "", title, show }).normalize("NFKC");
      const code = /^s(\d+)e(\d+)$/i.exec(label);
      if (code)
        return (
          Number(code[2]) === number &&
          (!season || Number(season[1]) === Number(code[1]))
        );
      const literal = /(?:^|\s)(?:episode|ep\.?)\s*(\d+)\b/i.exec(label);
      if (!literal || Number(literal[1]) !== number) return false;
      const series = /(?:^|\s)season\s+(\d+)\b/i.exec(label);
      return !season || (!!series && Number(series[1]) === Number(season[1]));
    },
  };
}
