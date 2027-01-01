import * as fs from 'fs';
import * as path from 'path';
import { elementChildren, parseXmlDocument, textContent } from '../compareMerge/xml/xmlDom';
import { findChild, getChildText, isValid1cIdentifier } from '../utils/xml/designerMetadataXmlHelpers';
import { getRoleRightByXmlName } from './roleRightsRegistry';
import { RIGHTS_PARITY_MATRIX_VERSION, resolveObjectRightsRule } from './rightsParityMatrix';

export interface RlsWorkspaceContext {
  readonly configRoot?: string;
  readonly sessionParameters: ReadonlySet<string>;
  readonly functionalOptions: ReadonlySet<string>;
  readonly knownObjects?: ReadonlySet<string>;
}

export interface RlsDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
  readonly objectName?: string;
  readonly rightName?: string;
  readonly templateName?: string;
}

export interface ParsedRlsTemplate {
  readonly name: string;
  readonly rawHeader: string;
  readonly paramNames: readonly string[];
  /** `null` when template header omits `(...)` (allows variadic calls like `ПоЗначениямРасширенный`). */
  readonly paramCount: number | null;
  readonly condition: string;
}

export interface RestrictionTemplatesValidationResult {
  readonly templates: ReadonlyMap<string, ParsedRlsTemplate>;
  readonly diagnostics: readonly RlsDiagnostic[];
}

const BUILTIN_RLS_HASH_KEYWORDS = new Set<string>([
  'если', 'if', 'тогда', 'then', 'иначеесли', 'elsif', 'иначе', 'else', 'конецесли', 'endif',
  'параметр', 'parameter',
  'текущаятаблица', 'currenttable',
  'имятекущейтаблицы', 'currenttablename',
  'текущееправодоступа', 'currentaccessright',
  'имятекущегоправадоступа', 'currentaccessrightname',
  'текущаяроль', 'currentrole',
  'имятекущейроли', 'currentrolename',
]);

function scanFolderNames(dir: string, ext: string): Set<string> {
  const names = new Set<string>();
  if (!fs.existsSync(dir)) {
    return names;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ext === '.xml' && entry.isFile() && entry.name.toLocaleLowerCase('en-US').endsWith('.xml')) {
      names.add(entry.name.slice(0, -4));
    } else if (ext === '.mdo' && entry.isDirectory()) {
      const mdo = path.join(dir, entry.name, `${entry.name}.mdo`);
      if (fs.existsSync(mdo)) {
        names.add(entry.name);
      }
    }
  }
  return names;
}

/** Discovers SessionParameters, FunctionalOptions, and Configuration `<ChildObjects>` for RLS reference checks. */
export function inspectRlsWorkspaceContext(configRoot?: string): RlsWorkspaceContext {
  if (!configRoot || !fs.existsSync(configRoot)) {
    return { sessionParameters: new Set(), functionalOptions: new Set() };
  }
  const designerCfg = path.join(configRoot, 'Configuration.xml');
  const edtCfg = path.join(configRoot, 'src', 'Configuration', 'Configuration.mdo');
  const isEdt = !fs.existsSync(designerCfg) && fs.existsSync(edtCfg);
  const sessionParameters = isEdt
    ? scanFolderNames(path.join(configRoot, 'src', 'SessionParameters'), '.mdo')
    : scanFolderNames(path.join(configRoot, 'SessionParameters'), '.xml');
  const functionalOptions = isEdt
    ? scanFolderNames(path.join(configRoot, 'src', 'FunctionalOptions'), '.mdo')
    : scanFolderNames(path.join(configRoot, 'FunctionalOptions'), '.xml');
  const knownObjects = new Set<string>();
  if (!isEdt && fs.existsSync(designerCfg)) {
    try {
      const doc = parseXmlDocument(fs.readFileSync(designerCfg, 'utf8'));
      const cfgEl = doc.root.localName === 'MetaDataObject' ? findChild(doc.root, 'Configuration') : doc.root;
      const children = findChild(cfgEl, 'ChildObjects');
      if (children) {
        for (const ch of elementChildren(children)) {
          const objName = textContent(ch).trim();
          if (objName) {
            knownObjects.add(`${ch.localName}.${objName}`);
          }
        }
      }
    } catch {
      // Ignore malformed Configuration.xml; RLS check still runs without knownObjects.
    }
  }
  return {
    configRoot,
    sessionParameters,
    functionalOptions,
    ...(knownObjects.size > 0 ? { knownObjects } : {}),
  };
}

/** Strips `//` line comments and string literal contents while preserving newlines for directive scanning. */
function stripCommentsAndStrings(
  source: string,
  templateName: string | undefined,
  objectName: string | undefined,
  rightName: string | undefined,
  out: RlsDiagnostic[],
): string {
  let result = '';
  let inString = false;
  let inComment = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inComment) {
      if (ch === '\n' || ch === '\r') {
        inComment = false;
        result += ch;
      }
      continue;
    }
    if (inString) {
      if (ch === '"') {
        if (next === '"') {
          i += 1;
        } else {
          inString = false;
          result += '"';
        }
      } else {
        result += ' ';
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      inComment = true;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      result += '"';
      continue;
    }
    result += ch;
  }
  if (inString) {
    out.push({
      severity: 'error',
      code: 'UNCLOSED_STRING_LITERAL',
      message: 'Незакрытый строковый литерал в условии RLS.',
      ...(templateName ? { templateName } : {}),
      ...(objectName ? { objectName } : {}),
      ...(rightName ? { rightName } : {}),
    });
  }
  return result;
}

function checkRlsConditionSyntax(
  condition: string,
  ctx: RlsWorkspaceContext | undefined,
  localParams: ReadonlySet<string>,
  meta: { readonly templateName?: string; readonly objectName?: string; readonly rightName?: string },
  out: RlsDiagnostic[],
): string {
  const cleaned = stripCommentsAndStrings(condition, meta.templateName, meta.objectName, meta.rightName, out);

  // Balanced parentheses
  let depth = 0;
  for (const ch of cleaned) {
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth < 0) {
        break;
      }
    }
  }
  if (depth !== 0) {
    out.push({
      severity: 'error',
      code: 'UNBALANCED_PARENTHESES',
      message: 'Несбалансированные скобки в условии RLS.',
      ...meta,
    });
  }

  // Balanced preprocessor directives (#Если/#Тогда/#ИначеЕсли/#Иначе/#КонецЕсли)
  const lines = cleaned.split(/\r?\n/);
  const stack: Array<'if' | 'else'> = [];
  for (const line of lines) {
    const tokens = line.match(/#[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*/gu) ?? [];
    for (let i = 0; i < tokens.length; i += 1) {
      const kw = tokens[i].slice(1).toLocaleLowerCase('ru-RU');
      if (kw === 'если' || kw === 'if') {
        const nextLineHasThen = tokens.slice(i + 1).some((t) => {
          const nkw = t.slice(1).toLocaleLowerCase('ru-RU');
          return nkw === 'тогда' || nkw === 'then';
        });
        if (!nextLineHasThen) {
          out.push({
            severity: 'error',
            code: 'MISSING_PREPROCESSOR_THEN',
            message: `В директиве ${tokens[i]} отсутствует #Тогда / #Then.`,
            ...meta,
          });
        }
        stack.push('if');
      } else if (kw === 'иначеесли' || kw === 'elsif') {
        if (stack.length === 0 || stack[stack.length - 1] === 'else') {
          out.push({
            severity: 'error',
            code: 'UNBALANCED_PREPROCESSOR',
            message: `Неожиданная директива ${tokens[i]} без открывающего #Если.`,
            ...meta,
          });
        }
      } else if (kw === 'иначе' || kw === 'else') {
        if (stack.length === 0 || stack[stack.length - 1] === 'else') {
          out.push({
            severity: 'error',
            code: 'UNBALANCED_PREPROCESSOR',
            message: `Неожиданная директива ${tokens[i]} без открывающего #Если.`,
            ...meta,
          });
        } else {
          stack[stack.length - 1] = 'else';
        }
      } else if (kw === 'конецесли' || kw === 'endif') {
        if (stack.length === 0) {
          out.push({
            severity: 'error',
            code: 'UNBALANCED_PREPROCESSOR',
            message: `Неожиданная директива ${tokens[i]} без открывающего #Если.`,
            ...meta,
          });
        } else {
          stack.pop();
        }
      }
    }
  }
  if (stack.length > 0) {
    out.push({
      severity: 'error',
      code: 'UNBALANCED_PREPROCESSOR',
      message: 'Незакрытая директива препроцессора #Если (отсутствует #КонецЕсли).',
      ...meta,
    });
  }

  // Validate &Param references against template params, SessionParameters, and FunctionalOptions
  const hasWorkspaceParams = Boolean(ctx && (ctx.sessionParameters.size > 0 || ctx.functionalOptions.size > 0));
  if (ctx) {
    const knownLower = new Set<string>([...localParams]);
    for (const p of ctx.sessionParameters) { knownLower.add(p.toLocaleLowerCase('ru-RU')); }
    for (const f of ctx.functionalOptions) { knownLower.add(f.toLocaleLowerCase('ru-RU')); }
    const paramRe = /&([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)/gu;
    let match: RegExpExecArray | null;
    while ((match = paramRe.exec(cleaned)) !== null) {
      const refName = match[1];
      const lower = refName.toLocaleLowerCase('ru-RU');
      if (!knownLower.has(lower)) {
        out.push({
          severity: hasWorkspaceParams ? 'error' : 'warning',
          code: 'UNRESOLVED_RLS_PARAMETER',
          message: `Параметр RLS "&${refName}" не найден среди SessionParameters или FunctionalOptions конфигурации.`,
          ...meta,
        });
      }
    }
  }
  return cleaned;
}

function countCallArgs(argSource: string): number {
  const trimmed = argSource.trim();
  if (!trimmed) {
    return 0;
  }
  let depth = 0;
  let count = 1;
  for (const ch of trimmed) {
    if (ch === '(') { depth += 1; }
    else if (ch === ')') { depth = Math.max(0, depth - 1); }
    else if (ch === ',' && depth === 0) { count += 1; }
  }
  return count;
}

function checkTemplateCalls(
  cleanedCondition: string,
  templates: ReadonlyMap<string, ParsedRlsTemplate>,
  meta: { readonly objectName?: string; readonly rightName?: string },
  out: RlsDiagnostic[],
): void {
  const callRe = /#([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*\(/gu;
  let match: RegExpExecArray | null;
  while ((match = callRe.exec(cleanedCondition)) !== null) {
    const rawName = match[1];
    const lower = rawName.toLocaleLowerCase('ru-RU');
    if (BUILTIN_RLS_HASH_KEYWORDS.has(lower)) {
      continue;
    }
    const tpl = templates.get(lower);
    if (!tpl) {
      out.push({
        severity: 'error',
        code: 'UNDEFINED_RLS_TEMPLATE',
        message: `Шаблон ограничения "#${rawName}" не объявлен в роли.`,
        templateName: rawName,
        ...meta,
      });
      continue;
    }
    if (tpl.paramCount !== null) {
      let depth = 1;
      let idx = callRe.lastIndex;
      while (idx < cleanedCondition.length && depth > 0) {
        if (cleanedCondition[idx] === '(') { depth += 1; }
        else if (cleanedCondition[idx] === ')') { depth -= 1; }
        idx += 1;
      }
      if (depth === 0) {
        const argCount = countCallArgs(cleanedCondition.slice(callRe.lastIndex, idx - 1));
        if (argCount !== tpl.paramCount) {
          out.push({
            severity: 'error',
            code: 'RLS_TEMPLATE_ARITY_MISMATCH',
            message: `Шаблон "#${tpl.name}" ожидает ${tpl.paramCount} аргумент(ов), передано ${argCount}.`,
            templateName: tpl.name,
            ...meta,
          });
        }
      }
    }
  }
}

function parseAndValidateTemplateElements(
  templateEls: readonly ReturnType<typeof elementChildren>[number][],
  ctx: RlsWorkspaceContext | undefined,
  out: RlsDiagnostic[],
): Map<string, ParsedRlsTemplate> {
  const templates = new Map<string, ParsedRlsTemplate>();
  for (const el of templateEls) {
    const rawHeader = getChildText(el, 'name');
    const conditionEl = findChild(el, 'condition');
    const condition = conditionEl ? textContent(conditionEl) : '';
    if (!condition.trim()) {
      out.push({
        severity: 'error',
        code: 'EMPTY_RLS_CONDITION',
        message: `Шаблон "${rawHeader || '<без имени>'}" содержит пустое <condition>.`,
        ...(rawHeader ? { templateName: rawHeader } : {}),
      });
    }
    if (!rawHeader) {
      out.push({ severity: 'error', code: 'EMPTY_TEMPLATE_NAME', message: 'Элемент <restrictionTemplate> не содержит <name>.' });
      continue;
    }
    const parenIdx = rawHeader.indexOf('(');
    const name = (parenIdx >= 0 ? rawHeader.slice(0, parenIdx) : rawHeader).trim();
    if (!isValid1cIdentifier(name)) {
      out.push({ severity: 'error', code: 'INVALID_TEMPLATE_NAME', message: `Некорректное имя шаблона RLS "${rawHeader}".`, templateName: rawHeader });
      continue;
    }
    let paramCount: number | null = null;
    const paramNames: string[] = [];
    const localParams = new Set<string>();
    if (parenIdx >= 0) {
      const closeIdx = rawHeader.lastIndexOf(')');
      if (closeIdx < parenIdx) {
        out.push({ severity: 'error', code: 'INVALID_TEMPLATE_NAME', message: `Незакрытая скобка параметров шаблона "${rawHeader}".`, templateName: name });
      } else {
        const inner = rawHeader.slice(parenIdx + 1, closeIdx).trim();
        const parts = inner ? inner.split(',').map((p) => p.trim()) : [];
        paramCount = parts.length;
        for (const p of parts) {
          if (!isValid1cIdentifier(p)) {
            out.push({ severity: 'error', code: 'INVALID_TEMPLATE_PARAM', message: `Некорректный параметр "${p}" в шаблоне "${name}".`, templateName: name });
            continue;
          }
          const lower = p.toLocaleLowerCase('ru-RU');
          if (localParams.has(lower)) {
            out.push({ severity: 'error', code: 'DUPLICATE_TEMPLATE_PARAM', message: `Дублируется параметр "${p}" в шаблоне "${name}".`, templateName: name });
          }
          localParams.add(lower);
          paramNames.push(p);
        }
      }
    }
    const key = name.toLocaleLowerCase('ru-RU');
    if (templates.has(key)) {
      out.push({ severity: 'error', code: 'DUPLICATE_TEMPLATE_NAME', message: `Дублируется имя шаблона RLS "${name}".`, templateName: name });
    } else {
      templates.set(key, { name, rawHeader, paramNames, paramCount, condition });
    }
    if (condition.trim()) {
      checkRlsConditionSyntax(condition, ctx, localParams, { templateName: name }, out);
    }
  }
  return templates;
}

/** Validates raw `<restrictionTemplate>...</restrictionTemplate>` fragments from the UI editor. */
export function validateRestrictionTemplatesText(
  text: string | undefined,
  workspaceContext?: RlsWorkspaceContext,
): RestrictionTemplatesValidationResult {
  const diagnostics: RlsDiagnostic[] = [];
  if (!text || !text.trim()) {
    return { templates: new Map(), diagnostics };
  }
  let doc;
  try {
    doc = parseXmlDocument(`<root>${text}</root>`);
  } catch (err) {
    diagnostics.push({
      severity: 'error',
      code: 'MALFORMED_RLS_XML',
      message: `Некорректный XML в restrictionTemplate: ${err instanceof Error ? err.message : String(err)}`,
    });
    return { templates: new Map(), diagnostics };
  }
  const templateEls = [];
  for (const ch of elementChildren(doc.root)) {
    if (ch.localName !== 'restrictionTemplate') {
      diagnostics.push({
        severity: 'error',
        code: 'UNEXPECTED_RLS_ELEMENT',
        message: `В поле шаблонов RLS допустим только <restrictionTemplate>, найден <${ch.name}>.`,
      });
    } else {
      templateEls.push(ch);
    }
  }
  const templates = parseAndValidateTemplateElements(templateEls, workspaceContext, diagnostics);
  return { templates, diagnostics };
}

/** Performs semantic & schema validation of a full Designer/EDT `Rights.xml` document. */
export function validateRightsXmlSemantics(
  rightsXml: string,
  workspaceContext?: RlsWorkspaceContext,
): RlsDiagnostic[] {
  const diagnostics: RlsDiagnostic[] = [];
  let doc;
  try {
    doc = parseXmlDocument(rightsXml);
  } catch (err) {
    diagnostics.push({
      severity: 'error',
      code: 'MALFORMED_RLS_XML',
      message: `Некорректный XML Rights.xml: ${err instanceof Error ? err.message : String(err)}`,
    });
    return diagnostics;
  }
  const children = elementChildren(doc.root);
  const templateEls = children.filter((c) => c.localName === 'restrictionTemplate');
  const templates = parseAndValidateTemplateElements(templateEls, workspaceContext, diagnostics);

  for (const objEl of children.filter((c) => c.localName === 'object')) {
    const objectName = getChildText(objEl, 'name');
    if (!objectName) {
      continue;
    }
    const rule = resolveObjectRightsRule(objectName);
    if (rule?.validationStatus === 'preserved-unvalidated') {
      diagnostics.push({
        severity: 'warning',
        code: 'UNVALIDATED_OBJECT_PRESERVED',
        message: `[${objectName}] Уровень "${rule.ruleKey}" не валидируется автоматически и сохраняется без потерь.`,
        objectName,
      });
    }
    if (
      workspaceContext?.knownObjects
      && objectName.split('.').length === 2
      && !objectName.startsWith('Configuration.')
      && !workspaceContext.knownObjects.has(objectName)
    ) {
      diagnostics.push({
        severity: 'warning',
        code: 'UNKNOWN_METADATA_OBJECT',
        message: `[${objectName}] Объект не найден в Configuration.xml.`,
        objectName,
      });
    }
    for (const rightEl of elementChildren(objEl).filter((c) => c.localName === 'right')) {
      const rightName = getChildText(rightEl, 'name');
      if (!rightName) {
        continue;
      }
      const isKnownRight = Boolean(getRoleRightByXmlName(rightName));
      if (!isKnownRight) {
        diagnostics.push({
          severity: 'warning',
          code: 'UNKNOWN_RIGHT_PRESERVED',
          message: `[${objectName}] Неизвестное право "${rightName}" сохраняется без потерь.`,
          objectName,
          rightName,
        });
      } else if (rule && rule.validationStatus === 'validated' && !rule.allowedRights.includes(rightName)) {
        diagnostics.push({
          severity: 'error',
          code: 'INAPPLICABLE_RIGHT',
          message: `[${objectName}] Право "${rightName}" неприменимо к "${rule.ruleKey}".`,
          objectName,
          rightName,
        });
      }
      const restrictionEl = findChild(rightEl, 'restrictionByCondition');
      if (restrictionEl) {
        if (rule && rule.validationStatus === 'validated' && !rule.rlsRights.includes(rightName)) {
          diagnostics.push({
            severity: 'error',
            code: 'RLS_NOT_SUPPORTED_ON_RIGHT',
            message: `[${objectName}] RLS-ограничение недопустимо для права "${rightName}" на "${rule.ruleKey}".`,
            objectName,
            rightName,
          });
        }
        const condEl = findChild(restrictionEl, 'condition');
        const condition = condEl ? textContent(condEl) : '';
        if (!condition.trim()) {
          diagnostics.push({
            severity: 'error',
            code: 'EMPTY_RLS_CONDITION',
            message: `[${objectName}.${rightName}] Пустое условие <restrictionByCondition>.`,
            objectName,
            rightName,
          });
        } else {
          const cleaned = checkRlsConditionSyntax(condition, workspaceContext, new Set(), { objectName, rightName }, diagnostics);
          checkTemplateCalls(cleaned, templates, { objectName, rightName }, diagnostics);
        }
      }
    }
  }
  return diagnostics;
}

/** Reads a Role's `Rights.xml` alongside parity matrix version and semantic RLS diagnostics for `cdt_object_model_get`. */
export function readRoleRightsWithDiagnostics(configRoot: string, roleName: string): {
  readonly roleName: string;
  readonly matrixVersion: string;
  readonly rightsFilePath: string;
  readonly exists: boolean;
  readonly rightsXml: string;
  readonly diagnostics: readonly RlsDiagnostic[];
} {
  const designerRights = path.join(configRoot, 'Roles', roleName, 'Ext', 'Rights.xml');
  const edtRights = path.join(configRoot, 'src', 'Roles', roleName, 'Ext', 'Rights.xml');
  const rightsFilePath = fs.existsSync(designerRights)
    ? designerRights
    : fs.existsSync(edtRights)
      ? edtRights
      : designerRights;
  if (!fs.existsSync(rightsFilePath)) {
    return {
      roleName,
      matrixVersion: RIGHTS_PARITY_MATRIX_VERSION,
      rightsFilePath,
      exists: false,
      rightsXml: '',
      diagnostics: [],
    };
  }
  const rightsXml = fs.readFileSync(rightsFilePath, 'utf8');
  const ctx = inspectRlsWorkspaceContext(configRoot);
  return {
    roleName,
    matrixVersion: RIGHTS_PARITY_MATRIX_VERSION,
    rightsFilePath,
    exists: true,
    rightsXml,
    diagnostics: validateRightsXmlSemantics(rightsXml, ctx),
  };
}
