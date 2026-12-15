import { scanBslInterceptorBlocks } from '../../extensionSupport/cfeProject/bslInterceptorScanner';

const SUPPORTED_DECORATORS = new Set(['перед', 'после', 'вместо', 'before', 'after', 'instead']);
const PROOF_REQUIRED_DECORATORS = new Set(['изменениеиконтроль', 'changeandvalidate']);
const BSL_IDENTIFIER = '[\\p{L}_][\\p{L}\\p{N}_]*';
const BSL_LINE_BREAK = /\r\n|\r|\n/u;
const DECORATOR_LINE = new RegExp(`^&\\s*(${BSL_IDENTIFIER})`, 'u');
const PROOF_DECORATOR_LINE = new RegExp(`^\\s*&\\s*(${BSL_IDENTIFIER})(?=\\s|\\(|$)`, 'u');
const ENGLISH_DECORATOR_LINE = new RegExp(`^&\\s*(${BSL_IDENTIFIER})\\s*\\(\\s*"(${BSL_IDENTIFIER})"\\s*\\)\\s*(?://.*)?$`, 'iu');

/** Lexical-only C&V presence gate for exact whole-file module copies. */
export function hasChangeAndValidateDecorator(content: Buffer): boolean {
  const codeLines = stripBslStringsAndComments(content.toString('utf8')).split(BSL_LINE_BREAK);
  return codeLines.some((line) => {
    const match = PROOF_DECORATOR_LINE.exec(line.replace(/^\uFEFF/u, ''));
    return Boolean(match && PROOF_REQUIRED_DECORATORS.has(match[1]!.toLocaleLowerCase()));
  });
}

/** Returns a reason when a selected module contains an unsupported or ambiguous intercept. */
export function unsupportedExtensionInterceptReason(content: Buffer): string | undefined {
  const source = content.toString('utf8').replace(/^\uFEFF/u, '');
  const originalLines = source.split(BSL_LINE_BREAK);
  const codeLines = stripBslStringsAndComments(source).split(BSL_LINE_BREAK);
  let hasRussianSupportedDecorator = false;

  for (let lineIndex = 0; lineIndex < codeLines.length; lineIndex++) {
    const codeLine = codeLines[lineIndex]!.trim();
    const match = DECORATOR_LINE.exec(codeLine);
    if (!match) {continue;}
    const decorator = match[1]!.toLocaleLowerCase();
    const hasCallShape = codeLine.slice(match[0].length).trimStart().startsWith('(');

    if (PROOF_REQUIRED_DECORATORS.has(decorator)) {
      return `Перехват ${match[1]} требует доказательства базового BSL-модуля и конкретного метода; без полного proof перенос заблокирован.`;
    }
    if (!SUPPORTED_DECORATORS.has(decorator)) {
      if (hasCallShape) {
        return `Неизвестная форма BSL-перехвата ${match[1]} блокирует перенос.`;
      }
      continue;
    }
    if (!hasCallShape) {
      return `Декоратор ${match[1]} имеет неподдерживаемую форму.`;
    }

    if (decorator === 'перед' || decorator === 'после' || decorator === 'вместо') {
      hasRussianSupportedDecorator = true;
      continue;
    }
    if (!isWellFormedEnglishDecorator(originalLines[lineIndex] ?? '', match[1]!)) {
      return `Декоратор ${match[1]} имеет неподдерживаемую форму.`;
    }
  }

  if (hasRussianSupportedDecorator) {
    try {
      const blocks = scanBslInterceptorBlocks(source);
      if (blocks.some((block) => block.interceptorKind === 'changeAndValidate')) {
        return 'Перехват ИзменениеИКонтроль требует доказательства базового BSL-модуля и конкретного метода; без полного proof перенос заблокирован.';
      }
    } catch (error) {
      return `Не удалось безопасно разобрать BSL-перехват: ${errorMessage(error)}.`;
    }
  }
  return undefined;
}

function isWellFormedEnglishDecorator(line: string, decorator: string): boolean {
  const match = ENGLISH_DECORATOR_LINE.exec(line.trim());
  return match?.[1]?.toLocaleLowerCase() === decorator.toLocaleLowerCase();
}

function stripBslStringsAndComments(source: string): string {
  let output = '';
  let inString = false;
  let inComment = false;
  for (let index = 0; index < source.length; index++) {
    const current = source[index]!;
    const next = source[index + 1];
    if (inComment) {
      if (current === '\r' || current === '\n') {
        inComment = false;
        output += current;
      } else {
        output += ' ';
      }
      continue;
    }
    if (inString) {
      if (current === '"' && next === '"') {
        output += '  ';
        index++;
        continue;
      }
      if (current === '"') {
        inString = false;
        output += ' ';
        continue;
      }
      output += current === '\r' || current === '\n' ? current : ' ';
      continue;
    }
    if (current === '/' && next === '/') {
      inComment = true;
      output += '  ';
      index++;
      continue;
    }
    if (current === '"') {
      inString = true;
      output += ' ';
      continue;
    }
    output += current;
  }
  return output;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
