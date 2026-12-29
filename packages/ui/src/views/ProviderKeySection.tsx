import type { ReactNode } from "react";
import type { SaviError } from "../lib/saviError";
import type { UserApiKey } from "../lib/types";
import FaultNotice from "./FaultNotice";
import { ProviderKeyForm, RemoveProviderKey } from "./ProviderKeyForm";

export default function ProviderKeySection({
  title,
  description,
  kind,
  keys,
  error,
  reload,
  keyName,
  renderDetails,
  beforeRemove,
  children,
}: {
  title: string;
  description?: string;
  kind: "ai" | "subtitle";
  keys: UserApiKey[] | null;
  error: SaviError | null;
  reload: () => void;
  keyName: (key: UserApiKey) => string;
  renderDetails: (key: UserApiKey, index: number) => ReactNode;
  beforeRemove?: () => Promise<void>;
  children?: ReactNode;
}) {
  return (
    <section
      className={
        "flex flex-col gap-3 rounded-card border border-border bg-surface p-4"
      }
    >
      <div>
        <h2 className="text-[15px] font-medium text-text">{title}</h2>
        {description && <p className="text-sm text-muted">{description}</p>}
      </div>
      {error && (
        <div>
          <FaultNotice fault={error} />
          <button className="settings-key-trigger" onClick={reload}>
            Retry
          </button>
        </div>
      )}
      {keys?.length ? (
        <ul className="flex flex-col gap-1.5">
          {keys.map((key, index) => (
            <li
              key={key.id}
              className="flex flex-wrap items-center gap-2 text-sm"
            >
              {renderDetails(key, index)}
              <RemoveProviderKey
                id={key.id}
                name={keyName(key)}
                beforeRemove={beforeRemove}
                onRemoved={reload}
              />
            </li>
          ))}
        </ul>
      ) : null}
      <ProviderKeyForm kind={kind} onSaved={reload} />
      {children}
    </section>
  );
}
