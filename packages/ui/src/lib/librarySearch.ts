/** Search titles typed with a Latin or Japanese keyboard in the same way. */
export function librarySearchKey(text: string): string {
  return text
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[\s._-]+/g, " ")
    .trim();
}
