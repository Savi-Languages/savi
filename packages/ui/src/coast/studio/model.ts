export type Screen = "home" | "shows" | "reader" | "answer" | "stats";
type Entry = {
  cover?: import("react").ReactNode;
  source?: import("../../lib/reading").EpisodeReadingSource;
  title: string;
  series: string;
  time: string;
};
type Word = {
  word: string;
  state: string;
  ruby?: string;
  prefix?: string;
  punct?: string;
};
export interface ScreenData {
  language: string;
  lang?: string;
  resume: Entry & { progress: number; label: string };
  next: Entry[];
  ready: string;
  shows: {
    id: string;
    name: string;
    image: "Harbor" | "Market" | "Fruit";
    description: string;
    progress?: string;
    lang?: string;
    cover?: import("react").ReactNode;
  }[];
  author: string;
  lines: Word[][];
  cue: number;
  seconds: number;
  length: number;
  elapsed: string;
  duration: string;
  card: {
    position: string;
    term: string;
    reading: string;
    meaning: string;
    sense: string;
    on: string;
    kun: string;
    hint: string;
    again: string;
    good: string;
    progress: number;
  };
  day: number;
  days: { label: string; amount: number[]; height: number }[];
  streak: string;
  total: string;
  average: string;
}
