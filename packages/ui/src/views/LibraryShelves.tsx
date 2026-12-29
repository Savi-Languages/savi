import ChoiceGroup from "../coast/ChoiceGroup";

type Shelf = "shows" | "books";

export default function LibraryShelves({
  value,
  onChange,
  className,
}: {
  value: Shelf;
  onChange: (shelf: Shelf) => void;
  className: string;
}) {
  return (
    <ChoiceGroup
      className={className}
      kind="filter"
      label="Library"
      value={value}
      options={[
        { value: "shows", label: "Shows" },
        { value: "books", label: "Books" },
      ]}
      onChange={onChange}
    />
  );
}
