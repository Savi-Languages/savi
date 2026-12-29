import type { ComponentProps, ReactNode } from "react";
import Icon from "./Icon";

export default function SearchField({
  className = "pref-find",
  icon = <Icon name="search" size={18} />,
  input,
  children,
}: {
  className?: string;
  icon?: ReactNode;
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
