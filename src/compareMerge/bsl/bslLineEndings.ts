/** Removes only trailing CR and LF code units without normalizing line endings. */
export function trimTrailingBslLineBreaks(source: string): string {
  let end = source.length;
  while (end > 0) {
    const code = source.charCodeAt(end - 1);
    if (code !== 10 && code !== 13) {break;}
    end -= 1;
  }
  return end === source.length ? source : source.slice(0, end);
}
