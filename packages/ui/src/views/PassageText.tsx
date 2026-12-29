import type { ReactNode, Ref } from "react";

export function WordSurface({
  reading,
  children,
}: {
  reading?: string;
  children: ReactNode;
}) {
  if (!reading || reading === children) return <>{children}</>;
  return (
    <ruby>
      {children}
      <rt>{reading}</rt>
    </ruby>
  );
}

export type TranslationState =
  | { status: "idle" | "loading" }
  | { status: "ready"; text: string }
  | { status: "error" };

export function PassageTranslation({
  state,
  retry,
  element,
}: {
  state: TranslationState;
  retry(): void;
  element?: Ref<HTMLSpanElement>;
}) {
  return (
    <span
      className="reading-passage-translation line-translation"
      lang="en"
      ref={element}
    >
      {state.status === "ready" && state.text}
      {(state.status === "idle" || state.status === "loading") && (
        <span role="status">Translating…</span>
      )}
      {state.status === "error" && (
        <button type="button" onClick={retry}>
          Translation unavailable · Retry
        </button>
      )}
    </span>
  );
}
