import Wordmark from "../brand/Wordmark";
import EntryScene from "./EntryScene";

export default function WelcomeIntro() {
  return (
    <>
      <div className="welcome-cover">
        <EntryScene />
        <strong>
          <Wordmark />
        </strong>
      </div>
      <h1>
        Hear a story.
        <br />
        Read along.
      </h1>
      <p>
        Follow a Japanese story, line by line. Tap a word to see what it means.
      </p>
    </>
  );
}
