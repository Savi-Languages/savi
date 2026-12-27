import { useState } from "react";
import ReadingDialog from "../views/ReadingDialog";
import Icon from "../views/Icon";
export default function Picker<T extends string>({
  label,
  value,
  items,
  change,
}: {
  label: string;
  value: T;
  items: readonly (readonly [T, string])[];
  change: (v: T) => void;
}) {
  const [open, toggle] = useState(false);
  const selected = items.find(([id]) => id === value)?.[1] ?? value;
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label + ", " + selected}
        className="coast-picker"
        onClick={() => toggle(true)}
      >
        {selected}
        <Icon name="forward" size={16} />
      </button>
      {open && (
        <ReadingDialog title={label} sheet onClose={() => toggle(false)}>
          <div className="coast-tools">
            {items.map(([id, title]) => (
              <button
                type="button"
                key={id}
                className="coast-sheet-row"
                aria-pressed={value === id}
                onClick={() => {
                  change(id);
                  toggle(false);
                }}
              >
                {title}
                {id === value && <Icon name="check" size={18} />}
              </button>
            ))}
          </div>
        </ReadingDialog>
      )}
    </>
  );
}
