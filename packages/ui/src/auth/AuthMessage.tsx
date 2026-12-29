import type { PropsWithChildren } from "react";

export default function AuthMessage({
  children,
  plain,
  role,
}: PropsWithChildren<{ plain?: boolean; role?: "status" | "alert" }>) {
  return (
    <div className="auth">
      <p className={plain ? undefined : "auth-sub"} role={role}>
        {children}
      </p>
    </div>
  );
}
