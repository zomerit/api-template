/**
 * `text` without any run of `char` at its end (`trimTrailing('https://a.com//', '/')` → `'https://a.com'`).
 * A loop, not `/\/+$/`: that regex retries the run from every position, quadratic on a long one.
 */
export function trimTrailing(text: string, char: string): string {
  let end = text.length
  while (end > 0 && text[end - 1] === char) end--
  return text.slice(0, end)
}
