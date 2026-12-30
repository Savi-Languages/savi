import type { ReactNode } from "react";
import type { WordExamples } from "../../lib/wordExamples";
import { styles } from "./cardMarkup";

export function ExplanationDisclosure({ children }: { children: ReactNode }) {
  return (
    <details open className="reading-study-disclosure">
      <summary>Examples and AI explanation</summary>
      {children}
    </details>
  );
}

export function ReviewExamples({
  wordExamples,
}: {
  wordExamples: WordExamples;
}) {
  return (
    <div className="space-y-3">
      <section aria-label="In-context explanation">
        <h3 className="font-medium">In-context explanation</h3>
        <p>{wordExamples.explanation}</p>
        {wordExamples.evidence && (
          <details className="mt-2 text-sm text-muted">
            <summary className="reader-source-line">Source line</summary>
            <p lang="ja" className="border-l-2 border-border pl-3 text-text">
              {wordExamples.evidence}
            </p>
          </details>
        )}
      </section>
      <section aria-label="Example sentences" className="space-y-2">
        <h3 className="font-medium">AI-generated example sentences</h3>
        {wordExamples.examples.map((example, i) => (
          <div className={styles.example} key={i}>
            <div lang="ja" className={`${styles["example-jp"]} text-text`}>
              {example.japanese}
            </div>
            {example.reading && (
              <div lang="ja" className={styles["example-reading"]}>
                {example.reading}
              </div>
            )}
            <div className={`${styles["example-en"]} text-text`}>
              {example.english}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
