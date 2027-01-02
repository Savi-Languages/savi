import type { PropsWithChildren, ReactNode } from "react";
import EntryFrame from "./EntryFrame";
import LoadingLabel from "../views/LoadingLabel";

export default function AuthMessage({
  children,
  role,
  title = "Account unavailable",
  actions,
}: PropsWithChildren<{
  role?: "status" | "alert";
  title?: string;
  actions?: ReactNode;
}>) {
  return (
    <EntryFrame>
      <section className="auth-card entry-result">
        {role === "status" ? (
          <p role="status">
            <LoadingLabel>{children}</LoadingLabel>
          </p>
        ) : (
          <>
            <h1>{title}</h1>
            <p role="alert">{children}</p>
            {actions && <div className="entry-actions">{actions}</div>}
          </>
        )}
      </section>
    </EntryFrame>
  );
}
