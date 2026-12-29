import { navigate } from "../lib/navigation";

export default function ShowLanguageSelect({
  currentLabel,
  value,
  className,
  onChange,
}: {
  currentLabel: string;
  value: "shows" | "all";
  className?: string;
  onChange?: () => void;
}) {
  return (
    <select
      aria-label="Show language"
      className={className}
      value={value}
      onChange={(event) => {
        navigate(
          event.target.value === "all"
            ? { page: "reading", shows: true }
            : { page: "relisten" },
          { replace: true },
        );
        onChange?.();
      }}
    >
      <option value="shows">{currentLabel}</option>
      <option value="all">All languages</option>
    </select>
  );
}
