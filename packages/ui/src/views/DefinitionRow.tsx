import type { ReactNode } from "react";

export function DefinitionRow({
  label,
  children,
  labelClassName,
  valueClassName,
}: {
  label: string;
  children: ReactNode;
  labelClassName?: string;
  valueClassName?: string;
}) {
  return (
    <div>
      <dt className={labelClassName}>{label}</dt>
      <dd className={valueClassName}>{children}</dd>
    </div>
  );
}

export function DefinitionList({
  items,
}: {
  items: Record<string, ReactNode>;
}) {
  return (
    <dl>
      {Object.entries(items).map(([label, value]) => (
        <DefinitionRow key={label} label={label}>
          {value}
        </DefinitionRow>
      ))}
    </dl>
  );
}
