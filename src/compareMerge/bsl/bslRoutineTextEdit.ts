import type { BslTextRange } from '../../bsl/bslRoutineTypes';
import { splitSourceLines } from './bslRoutineLogicalScanner';

/** Converts a 1-based BSL line/column range into 0-based UTF-16 string offsets. */
export function offsetRangeFor(
  source: string,
  range: BslTextRange
): { start: number; end: number } | undefined {
  const start = offsetForPosition(source, range.startLine, range.startColumn);
  const end = offsetForPosition(source, range.endLine, range.endColumn);
  return start === undefined || end === undefined || end < start ? undefined : { start, end };
}

/** Converts a 1-based BSL line/column coordinate into a 0-based UTF-16 string offset. */
export function offsetForPosition(
  source: string,
  lineNumber: number,
  columnNumber: number
): number | undefined {
  if (lineNumber < 1 || columnNumber < 1) {
    return undefined;
  }

  const lines = splitSourceLines(source);
  const line = lines[lineNumber - 1];
  if (!line || columnNumber > line.text.length + 1) {
    return undefined;
  }

  let lineStart = 0;
  for (let i = 0; i < lineNumber - 1; i += 1) {
    lineStart += lines[i]!.text.length + lines[i]!.eol.length;
  }
  return lineStart + columnNumber - 1;
}

/** Steps back across a single CRLF/LF/CR sequence immediately before `start`. */
export function removePrecedingEolStart(source: string, start: number): number {
  if (start >= 2 && source.slice(start - 2, start) === '\r\n') {
    return start - 2;
  }
  if (start >= 1 && (source[start - 1] === '\n' || source[start - 1] === '\r')) {
    return start - 1;
  }

  return start;
}

/** Returns the first line ending found in `source`, or `undefined` when single-line. */
export function detectOptionalEol(source: string): string | undefined {
  const crlf = source.indexOf('\r\n');
  if (crlf >= 0) {
    return '\r\n';
  }
  const lf = source.indexOf('\n');
  if (lf >= 0) {
    return '\n';
  }
  const cr = source.indexOf('\r');
  return cr >= 0 ? '\r' : undefined;
}

/** Strips trailing LF/CR characters without regex backtracking. */
export function trimTrailingLineBreaks(source: string): string {
  let end = source.length;
  while (end > 0) {
    const char = source.charCodeAt(end - 1);
    if (char !== 10 && char !== 13) {
      break;
    }
    end -= 1;
  }

  return end === source.length ? source : source.slice(0, end);
}
