import "./choice.css";

interface Props<T extends string> {
  label: string;
  options: readonly { value: T; label: string }[];
  value: NoInfer<T>;
  onChange: (value: T) => void;
  /** A destination identifies the current page. A filter is pressed. */
  kind: "navigation" | "filter";
  className?: string;
  disabled?: boolean;
}

/** Controlled. Keep history, permissions and async work with the caller. */
export default function ChoiceGroup<T extends string>({
  label,
  options,
  value,
  onChange,
  kind,
  className,
  disabled,
}: Props<T>) {
  const navigation = kind === "navigation";
  const Group = navigation ? "nav" : "div";
  return (
    <Group
      aria-label={label}
      role={navigation ? undefined : "group"}
      className={["coast-choice", className].filter(Boolean).join(" ")}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            disabled={disabled}
            type="button"
            aria-current={navigation && selected ? "true" : undefined}
            aria-pressed={navigation ? undefined : selected}
            onClick={() => {
              if (!selected || navigation) onChange(option.value);
            }}
          >
            {option.label}
          </button>
        );
      })}
    </Group>
  );
}
