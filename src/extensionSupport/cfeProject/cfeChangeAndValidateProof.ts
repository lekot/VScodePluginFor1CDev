export interface CfeChangeAndValidateDeletionSegment {
  readonly text: string;
  readonly baseStartOffset: number;
  readonly baseEndOffset: number;
}

export type CfeChangeAndValidateProofResult =
  | { readonly ok: true; readonly deletionSegments: readonly CfeChangeAndValidateDeletionSegment[] }
  | { readonly ok: false; readonly reason: string };

type MarkerKind = 'insert' | 'delete';

interface MarkerFrame {
  readonly kind: MarkerKind;
  readonly startLine: number;
  readonly parent?: MarkerFrame;
  endLine?: number;
}

interface MarkerLine {
  readonly line: string;
  readonly marker?: { readonly kind: MarkerKind; readonly closing: boolean };
}

const MARKERS = new Map<string, { readonly kind: MarkerKind; readonly closing: boolean }>([
  ['#вставка', { kind: 'insert', closing: false }],
  ['#конецвставки', { kind: 'insert', closing: true }],
  ['#удаление', { kind: 'delete', closing: false }],
  ['#конецудаления', { kind: 'delete', closing: true }],
]);

/** Proves deletion blocks from a controlled method against its pinned base method body. */
export function proveChangeAndValidateBaseSegments(
  baseMethodBody: string,
  changeAndValidateMethodBody: string,
): CfeChangeAndValidateProofResult {
  const base = normalizeEol(baseMethodBody.replace(/^\uFEFF/u, ''));
  const controlled = normalizeEol(changeAndValidateMethodBody.replace(/^\uFEFF/u, ''));
  let markerLines: MarkerLine[];
  try {
    markerLines = lexMarkerLines(controlled);
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
  const stack: MarkerFrame[] = [];
  const frames: MarkerFrame[] = [];

  for (const [lineIndex, line] of markerLines.entries()) {
    const marker = line.marker;
    if (!marker) { continue; }
    if (marker.closing) {
      const frame = stack[stack.length - 1];
      if (!frame || frame.kind !== marker.kind) {
        return failure(`Несогласованный закрывающий C&V marker в строке ${lineIndex + 1}.`);
      }
      frame.endLine = lineIndex;
      stack.pop();
      continue;
    }
    const frame: MarkerFrame = {
      kind: marker.kind,
      startLine: lineIndex,
      ...(stack.length > 0 ? { parent: stack[stack.length - 1] } : {}),
    };
    frames.push(frame);
    stack.push(frame);
  }
  if (stack.length > 0) {
    return failure('В C&V-маркерах остался незакрытый блок.');
  }

  const reconstructedBaseBody = markerLines.filter((line, lineIndex) => {
    if (line.marker) { return false; }
    return !frames.some((frame) => frame.kind === 'insert'
      && frame.startLine < lineIndex && frame.endLine !== undefined && lineIndex < frame.endLine);
  }).map((line) => line.line).join('\n');
  if (reconstructedBaseBody !== base) {
    return failure('После удаления #Вставка и marker-строк C&V-тело не совпадает с точным телом базового метода.');
  }

  const deletionFrames = frames.filter((frame) => frame.kind === 'delete');
  if (deletionFrames.length === 0) {
    return failure('В C&V-процедуре нет доказуемых блоков #Удаление.');
  }

  const deletionSegments: CfeChangeAndValidateDeletionSegment[] = [];
  for (const frame of deletionFrames) {
    if (frame.parent || frames.some((candidate) => candidate.parent === frame)) {
      return failure('Вложенный C&V-блок #Удаление неоднозначен для доказательства базового диапазона.');
    }
    const endLine = frame.endLine;
    if (endLine === undefined) { return failure('Блок #Удаление не закрыт.'); }
    const text = markerLines.slice(frame.startLine + 1, endLine)
      .filter((line) => !line.marker)
      .map((line) => line.line)
      .join('\n');
    if (text.trim().length === 0) {
      return failure('Пустой блок #Удаление не подтверждает исходный код.');
    }
    const match = findUniqueLineSpan(base, text);
    if (!match) {
      return failure('Блок #Удаление не найден ровно один раз в базовом методе.');
    }
    const previous = deletionSegments[deletionSegments.length - 1];
    if (previous && previous.baseEndOffset > match.start) {
      return failure('Блоки #Удаление перекрываются или расположены не в порядке базового метода.');
    }
    deletionSegments.push({ text, baseStartOffset: match.start, baseEndOffset: match.end });
  }

  return { ok: true, deletionSegments };
}

function lexMarkerLines(source: string): MarkerLine[] {
  const masked = maskStringsAndComments(source);
  return source.split('\n').map((line, index) => {
    const normalizedLine = line.replace(/^\uFEFF/u, '');
    const cleanLine = masked[index] ?? '';
    const markerText = normalizedLine.trim().toLocaleLowerCase('ru-RU');
    const marker = MARKERS.get(markerText);
    const markerLikeLine = /^\s*#\s*(?:вставка|конецвставки|удаление|конецудаления)(?=\s|$)/iu.test(cleanLine);
    if (markerLikeLine && (!marker || cleanLine.trim().toLocaleLowerCase('ru-RU') !== markerText)) {
      throw new Error(`Некорректная standalone-форма C&V marker в строке ${index + 1}.`);
    }
    return {
      line: normalizedLine,
      ...(marker && cleanLine.trim().toLocaleLowerCase('ru-RU') === markerText ? { marker } : {}),
    };
  });
}

/** Masks BSL strings/comments while retaining line and column boundaries for marker checks. */
function maskStringsAndComments(source: string): string[] {
  const lines = source.split('\n');
  const masked: string[] = [];
  let inString = false;
  for (const line of lines) {
    let output = '';
    let inComment = false;
    for (let index = 0; index < line.length; index++) {
      const current = line[index]!;
      const next = line[index + 1];
      if (inComment) { output += ' '; continue; }
      if (inString) {
        if (current === '"' && next === '"') { output += '  '; index++; continue; }
        if (current === '"') { inString = false; }
        output += ' ';
        continue;
      }
      if (current === '/' && next === '/') {
        inComment = true;
        output += '  ';
        index++;
        continue;
      }
      if (current === '"') { inString = true; output += ' '; continue; }
      output += current;
    }
    masked.push(output);
  }
  return masked;
}

function findUniqueLineSpan(base: string, segment: string): { readonly start: number; readonly end: number } | undefined {
  const matches: Array<{ readonly start: number; readonly end: number }> = [];
  let cursor = 0;
  while (cursor <= base.length - segment.length) {
    const start = base.indexOf(segment, cursor);
    if (start < 0) { break; }
    const end = start + segment.length;
    if ((start === 0 || base[start - 1] === '\n') && (end === base.length || base[end] === '\n')) {
      matches.push({ start, end });
    }
    cursor = start + 1;
  }
  return matches.length === 1 ? matches[0] : undefined;
}

function normalizeEol(value: string): string {
  return value.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n');
}

function failure(reason: string): CfeChangeAndValidateProofResult {
  return { ok: false, reason };
}
