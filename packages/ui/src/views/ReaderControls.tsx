import PreferenceSwitch from "./PreferenceSwitch";

export function ReaderToggle({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <PreferenceSwitch
      className="coast-after"
      checked={checked}
      onChange={onChange}
      label={label}
      role="checkbox"
    >
      <span>
        {label}
        <small>{description}</small>
      </span>
    </PreferenceSwitch>
  );
}

export function ReaderSelect<const T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | undefined;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <label>
      {label}
      <select
        value={value}
        onChange={(event) => {
          const selected = options.find(([id]) => id === event.target.value);
          if (selected) onChange(selected[0]);
        }}
      >
        {options.map(([id, text]) => (
          <option key={id} value={id}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}
