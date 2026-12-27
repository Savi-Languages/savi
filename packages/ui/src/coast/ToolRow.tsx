import Icon, { type IconName } from "../views/Icon";
import "./tool-row.css";

export function ToolRow({
  title,
  detail,
  icon,
  select,
  label,
  disabled,
}: {
  title: string;
  detail?: string;
  icon: IconName;
  select: () => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <button
      className="coast-tool-row"
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={select}
    >
      <span>
        <Icon name={icon} size={20} />
      </span>
      <strong>
        {title}
        {detail && <small>{detail}</small>}
      </strong>
      <Icon name="forward" size={16} />
    </button>
  );
}
