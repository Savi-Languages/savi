/** Providers sometimes emphasize Japanese terms even when asked for prose.
 * Render those terms as text. No HTML from the answer is interpreted. */
export default function ReaderAnswerText({ text }: { text: string }) {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/u).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4)
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2)
      return <span key={i}>{part.slice(1, -1)}</span>;
    return part;
  });
}
