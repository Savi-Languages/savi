import Icon from "../Icon";
import CardPreferences from "../CardPreferences";
import { useState } from "react";
import type { CardDisplay } from "../../lib/reviewCard";

export function CardDisplayOptions({
  value,
  onChange,
}: {
  value: CardDisplay;
  onChange: (v: CardDisplay) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="coast-sheet-row episode-display-open"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Icon name="sliders" size={20} />
        <span>Card display</span>
      </button>
      {open && (
        <CardPreferences
          episode
          value={value}
          onChange={onChange}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}
