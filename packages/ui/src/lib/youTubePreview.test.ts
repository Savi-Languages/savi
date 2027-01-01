import { expect, it } from "vitest";
import { youTubeLinks } from "./youTubePreview";

const full = "https://www.youtube.com/watch?v=Example_Q-A";
const short = "https://youtu.be/Example_Q-A";
it("sends only a public ID and whole seconds to an isolated player", () => {
  const embed = "https://www.youtube-nocookie.com/embed/Example_Q-A";
  expect(youTubeLinks(full, 3629)).toEqual({
    embed: embed + "?playsinline=1&start=3",
    watch: full + "&t=3s",
  });
  expect(youTubeLinks(short, 0)).toEqual({
    embed: embed + "?playsinline=1",
    watch: full,
  });
});
it.each([-1, NaN, 0.3, Infinity, Number.MAX_SAFE_INTEGER + 1])(
  "does not substitute zero for invalid cue %s",
  (start) => expect(youTubeLinks(full, start)).toBeUndefined(),
);
it.each([
  full.replace("https:", "http:"),
  short + "/path",
  full.replace("www.", "user@"),
  full.replace(".com", ".com.example.test"),
  full + "&list=private",
  short + "?si=secret",
  full + "#secret",
  full.slice(0, -1),
  full + "x",
  "https://example.test/video",
  "https://www.youtube.com/embed/Example_Q-A",
  "https://www.youtube.com/signin?next=" + short,
  "https://www.youtube.com/profile/../watch?v=Example_Q-A",
  "https://www.youtube.com/watch?v=bad%2Finput",
])("keeps unsupported or sensitive input offline (%s)", (link) => {
  expect(youTubeLinks(link, 3000)).toBeUndefined();
});
