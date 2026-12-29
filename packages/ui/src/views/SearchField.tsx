import type { ComponentProps, ReactNode } from "react";

export default function SearchField({
  className,
  icon,
  input,
  children,
}: {
  className: string;
  icon: ReactNode;
  input: Omit<ComponentProps<"input">, "type"> & { "data-key"?: string };
  children?: ReactNode;
}) {
  return (
    <div className={className}>
      {icon}
      <input type="search" {...input} />
      {children}
    </div>
  );
}
