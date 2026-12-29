export default function CountTable({
  caption,
  captionClassName,
  rowHeading,
  countHeading,
  rows,
  className,
}: {
  caption: string;
  captionClassName: string;
  rowHeading: string;
  countHeading: string;
  rows: { key: number; label: string; count: number }[];
  className?: string;
}) {
  const classes = ["w-full text-left tabular-nums", className];
  return (
    <table className={classes.filter(Boolean).join(" ")}>
      <caption className={captionClassName}>{caption}</caption>
      <thead className="text-muted">
        <tr>
          <th scope="col">{rowHeading}</th>
          <th scope="col" className="text-right">
            {countHeading}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ key, label, count }) => (
          <tr key={key} className="border-t border-border">
            <th scope="row" className="py-2 font-normal">
              {label}
            </th>
            <td className="text-right">{count.toLocaleString()}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
