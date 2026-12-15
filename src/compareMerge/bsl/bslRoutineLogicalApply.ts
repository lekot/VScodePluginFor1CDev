import { parseBslRoutines } from '../../bsl/routineRangeProvider';
import type { BslRoutineLogicalAnchor, BslRoutineLogicalMergePlan, BslRoutineLogicalRoutineProvenance, BslRoutineLogicalSnapshot } from './bslRoutineMergePlanTypes';
import { scanBslRoutineLogicalOutline, splitSourceLines } from './bslRoutineLogicalScanner';

export function findLogicalRoutineSnapshot(
  source: string,
  expected: BslRoutineLogicalRoutineProvenance,
): BslRoutineLogicalSnapshot | undefined {
  const parsed = parseBslRoutines(source);
  if (parsed.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {return undefined;}
  const matches = parsed.routines.filter((routine) => routine.normalizedName === expected.normalizedName
    && routine.kind === expected.kind
    && routine.exported === expected.exported);
  return matches.length === 1 ? { source, routine: matches[0]! } : undefined;
}

export function applyLogicalInsertBlocks(
  current: BslRoutineLogicalSnapshot,
  plan: BslRoutineLogicalMergePlan,
): string | undefined {
  const scan = scanBslRoutineLogicalOutline(current);
  const eol = scan.eol;
  const insertions: { offset: number; text: string }[] = [];

  for (const operation of plan.operations) {
    if (operation.kind !== 'insertBlock') {return undefined;}
    const afterLine = anchorEndLine(scan, operation.startAnchor);
    if (afterLine === undefined) {return undefined;}
    const offset = offsetAfterLine(current.source, afterLine);
    if (offset === undefined) {return undefined;}
    insertions.push({
      offset,
      text: ensureTrailingEol(normalizeBslEol(operation.sourceText, eol), eol),
    });
  }

  let nextSource = current.source;
  insertions.sort((left, right) => right.offset - left.offset);
  for (const insertion of insertions) {
    nextSource = nextSource.slice(0, insertion.offset) + insertion.text + nextSource.slice(insertion.offset);
  }
  return nextSource;
}

function anchorEndLine(
  scanResult: ReturnType<typeof scanBslRoutineLogicalOutline>,
  anchor: BslRoutineLogicalAnchor,
): number | undefined {
  if (anchor.kind === 'sentinel') {
    const section = scanResult.outline.sections[anchor.sectionId];
    if (!section) {return undefined;}
    if (anchor.sentinel === 'section-start') {
      return isLineNumber(section.startLine) ? section.startLine - 1 : undefined;
    }
    if (anchor.sentinel === 'section-end') {
      return isLineNumber(section.endLine) ? section.endLine : undefined;
    }
    return undefined;
  }
  if (anchor.kind !== 'node') {return undefined;}
  const endLine = scanResult.outline.nodesByPath[anchor.path]?.range.endLine;
  return isLineNumber(endLine) ? endLine : undefined;
}

function isLineNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

export function normalizeBslEol(text: string, eol: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, eol);
}

function ensureTrailingEol(text: string, eol: string): string {
  return text.endsWith(eol) ? text : `${text}${eol}`;
}

function offsetAfterLine(source: string, lineNumber: number): number | undefined {
  if (!Number.isInteger(lineNumber) || lineNumber < 0) {return undefined;}
  if (lineNumber === 0) {return 0;}
  const lines = splitSourceLines(source);
  if (lineNumber < 0 || lineNumber > lines.length) {return undefined;}
  return lines.slice(0, lineNumber).reduce((offset, line) => offset + line.text.length + line.eol.length, 0);
}
