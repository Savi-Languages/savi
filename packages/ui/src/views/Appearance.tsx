import { gradeDisplay, setGradeDisplay } from "../lib/gradeDisplay";
import { useState } from "react";
import ChoiceGroup from "../coast/ChoiceGroup";
import { appearance, changeAppearance } from "../lib/appearance";

export default function Appearance() {
  const [grades, setGrades] = useState(gradeDisplay);
  const [value, setValue] = useState(appearance);
  return (
    <section className="coast-appearance">
      <h2>Appearance</h2>
      <ChoiceGroup
        kind="filter"
        label="Appearance"
        value={value}
        options={[
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
          { value: "system", label: "System" },
        ]}
        onChange={(next) => {
          changeAppearance(next);
          setValue(next);
        }}
      />
      <h2>Flashcard ratings</h2>
      <ChoiceGroup
        kind="filter"
        label="Flashcard ratings"
        value={grades}
        options={[
          { value: "simple", label: "Two buttons" },
          { value: "full", label: "Four buttons" },
        ]}
        onChange={(next) => {
          setGradeDisplay(next);
          setGrades(next);
        }}
      />
    </section>
  );
}
