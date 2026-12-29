import { useId, useRef } from "react";
import Icon, { type IconName } from "../Icon";
export function ImportFile({
  label,
  icon,
  file,
  formats,
  accept,
  disabled,
  onChoose,
  onRemove,
}: {
  label: string;
  icon: IconName;
  file: File | null;
  formats: string;
  accept: string;
  disabled: boolean;
  onChoose(files: FileList | null): void;
  onRemove?: () => void;
}) {
  const description = useId();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="reading-import-row">
      <label className="reading-import-file">
        <Icon name={icon} size={21} />
        <span>
          <strong>
            {file
              ? label
              : icon === "file"
                ? "Choose text or transcript"
                : "Choose audiobook"}
          </strong>
          <small id={description}>{file?.name ?? formats}</small>
        </span>
        <span aria-hidden="true">
          {file ? "Change" : <Icon name="chevronRight" size={16} />}
        </span>
        <input
          ref={input}
          type="file"
          aria-label={label}
          aria-describedby={description}
          accept={accept}
          disabled={disabled}
          onChange={(event) => onChoose(event.target.files)}
        />
      </label>
      {file && onRemove && (
        <button
          type="button"
          className="reading-remove-attachment"
          aria-label={`Remove ${label.toLowerCase()}`}
          title={`Remove ${file.name}`}
          disabled={disabled}
          onClick={() => {
            if (input.current) input.current.value = "";
            onRemove();
            input.current?.focus({ preventScroll: true });
          }}
        >
          <Icon name="x" size={18} />
        </button>
      )}
    </div>
  );
}
