import { Glyph } from "../coast/studio/Glyph";
export default function WelcomeIntro() {
  return (
    <>
      <div className="welcome-cover">
        <Glyph name="Harbor" />
        <strong>
          <Glyph name="Logo" />
          soak
        </strong>
      </div>
      <h1>
        A story you can
        <br />
        hear and read.
      </h1>
      <p>
        Listen in Japanese. Tap a word as you go, then come back to it in the
        story.
      </p>
    </>
  );
}
