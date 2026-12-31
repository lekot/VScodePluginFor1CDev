import { validateElementName } from '../utils/elementNameValidator';
import {
  HTTP_SERVICE_METHODS,
  HTTP_SERVICE_REUSE_SESSIONS_VALUES,
  type HttpServiceDiagnostic,
  type HttpServiceModel,
} from './httpServiceTypes';

const VALID_METHODS = new Set<string>(HTTP_SERVICE_METHODS);
const VALID_REUSE = new Set<string>(HTTP_SERVICE_REUSE_SESSIONS_VALUES);

/** Extracts placeholder names like `orderId` from `/orders/{orderId}/items/{itemId}`. */
export function extractUrlTemplateParams(template: string): string[] {
  const params: string[] = [];
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf('{', i);
    if (open < 0) {
      break;
    }
    const close = template.indexOf('}', open + 1);
    if (close < 0) {
      break;
    }
    const name = template.slice(open + 1, close).trim();
    if (name && !name.includes('{')) {
      params.push(name);
    }
    i = close + 1;
  }
  return params;
}

/** Checks that `{param}` braces are balanced and contain valid non-empty parameter identifiers. */
export function hasMalformedTemplateBraces(template: string): boolean {
  let depth = 0;
  let start = -1;
  for (let i = 0; i < template.length; i += 1) {
    const ch = template[i];
    if (ch === '{') {
      if (depth > 0) {
        return true;
      }
      depth = 1;
      start = i;
    } else if (ch === '}') {
      if (depth === 0) {
        return true;
      }
      const param = template.slice(start + 1, i).trim();
      if (!param || validateElementName(param, []) !== null) {
        return true;
      }
      depth = 0;
      start = -1;
    }
  }
  return depth !== 0;
}

function trimBoundarySlashes(value: string, trimEnd: boolean): string {
  let start = 0;
  while (start < value.length && value[start] === '/') {
    start += 1;
  }
  let end = value.length;
  if (trimEnd) {
    while (end > start && value[end - 1] === '/') {
      end -= 1;
    }
  }
  return value.slice(start, end);
}

/** Builds the effective 1C HTTP service route preview: `/hs/<rootURL><template>`. */
export function buildEffectiveRoute(rootUrl: string, template: string): string {
  const root = trimBoundarySlashes(rootUrl.trim(), true);
  const tpl = trimBoundarySlashes(template.trim(), false);
  const prefix = root ? `/hs/${root}` : '/hs';
  return tpl ? `${prefix}/${tpl}` : prefix;
}

/** Validates an HTTPService model for structural and platform constraints. */
export function validateHttpServiceModel(
  model: HttpServiceModel,
  knownHandlers?: ReadonlySet<string>,
): HttpServiceDiagnostic[] {
  const diagnostics: HttpServiceDiagnostic[] = [];

  if (!model.rootURL.trim()) {
    diagnostics.push({
      severity: 'error',
      code: 'EMPTY_ROOT_URL',
      message: 'Корневой URL (RootURL) не может быть пустым.',
    });
  }
  if (!VALID_REUSE.has(model.reuseSessions)) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_REUSE_SESSIONS',
      message: `Недопустимое значение ReuseSessions: ${model.reuseSessions}.`,
    });
  }
  if (!Number.isInteger(model.sessionMaxAge) || model.sessionMaxAge < 0) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_SESSION_MAX_AGE',
      message: 'Время жизни сеанса (SessionMaxAge) должно быть целым числом >= 0.',
    });
  }

  const seenTemplateNames = new Set<string>();
  const seenTemplatePaths = new Map<string, string>();

  for (const tpl of model.urlTemplates) {
    const tplNameError = validateElementName(tpl.name, []);
    if (tplNameError) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_TEMPLATE_NAME',
        message: `Некорректное имя шаблона URL «${tpl.name}»: ${tplNameError}`,
        templateName: tpl.name,
      });
    }
    const tplKey = tpl.name.trim().toLocaleLowerCase('ru-RU');
    if (tplKey) {
      if (seenTemplateNames.has(tplKey)) {
        diagnostics.push({
          severity: 'error',
          code: 'DUPLICATE_TEMPLATE_NAME',
          message: `Дублирующееся имя шаблона URL: «${tpl.name}».`,
          templateName: tpl.name,
        });
      }
      seenTemplateNames.add(tplKey);
    }

    const rawTemplate = tpl.template.trim();
    if (!rawTemplate) {
      diagnostics.push({
        severity: 'error',
        code: 'EMPTY_TEMPLATE',
        message: `У шаблона «${tpl.name}» не заполнен путь Template.`,
        templateName: tpl.name,
      });
    } else {
      if (!rawTemplate.startsWith('/')) {
        diagnostics.push({
          severity: 'warning',
          code: 'TEMPLATE_MISSING_SLASH',
          message: `Шаблон «${tpl.name}» рекомендуется начинать со знака «/».`,
          templateName: tpl.name,
        });
      }
      if (hasMalformedTemplateBraces(rawTemplate)) {
        diagnostics.push({
          severity: 'error',
          code: 'MALFORMED_TEMPLATE_PARAMS',
          message: `В шаблоне «${tpl.name}» некорректные фигурные скобки параметров: ${rawTemplate}.`,
          templateName: tpl.name,
        });
      }
      const normPath = normalizeRouteKey(rawTemplate);
      const prevOwner = seenTemplatePaths.get(normPath);
      if (prevOwner) {
        diagnostics.push({
          severity: 'warning',
          code: 'DUPLICATE_TEMPLATE_PATH',
          message: `Путь «${rawTemplate}» совпадает с шаблоном «${prevOwner}».`,
          templateName: tpl.name,
        });
      } else {
        seenTemplatePaths.set(normPath, tpl.name);
      }
    }

    const seenMethodNames = new Set<string>();
    const seenHttpMethods = new Set<string>();
    for (const method of tpl.methods) {
      const mNameError = validateElementName(method.name, []);
      if (mNameError) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_METHOD_NAME',
          message: `Некорректное имя метода «${method.name}» в «${tpl.name}»: ${mNameError}`,
          templateName: tpl.name,
          methodName: method.name,
        });
      }
      const mKey = method.name.trim().toLocaleLowerCase('ru-RU');
      if (mKey) {
        if (seenMethodNames.has(mKey)) {
          diagnostics.push({
            severity: 'error',
            code: 'DUPLICATE_METHOD_NAME',
            message: `Дублирующееся имя метода «${method.name}» в шаблоне «${tpl.name}».`,
            templateName: tpl.name,
            methodName: method.name,
          });
        }
        seenMethodNames.add(mKey);
      }
      if (!VALID_METHODS.has(method.httpMethod)) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_HTTP_METHOD',
          message: `Недопустимый HTTP-метод «${method.httpMethod}» в «${tpl.name}.${method.name}».`,
          templateName: tpl.name,
          methodName: method.name,
        });
      } else if (seenHttpMethods.has(method.httpMethod)) {
        diagnostics.push({
          severity: 'error',
          code: 'DUPLICATE_HTTP_METHOD',
          message: `HTTP-метод ${method.httpMethod} уже определён в шаблоне «${tpl.name}».`,
          templateName: tpl.name,
          methodName: method.name,
        });
      } else {
        seenHttpMethods.add(method.httpMethod);
      }

      const handler = method.handler.trim();
      if (!handler) {
        diagnostics.push({
          severity: 'warning',
          code: 'EMPTY_HANDLER',
          message: `Для метода «${tpl.name}.${method.name}» не задан обработчик.`,
          templateName: tpl.name,
          methodName: method.name,
        });
      } else if (validateElementName(handler, []) !== null) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_HANDLER_NAME',
          message: `Некорректное имя обработчика «${handler}» в «${tpl.name}.${method.name}».`,
          templateName: tpl.name,
          methodName: method.name,
        });
      } else if (knownHandlers && !knownHandlers.has(handler.toLocaleLowerCase('ru-RU'))) {
        diagnostics.push({
          severity: 'warning',
          code: 'MISSING_BSL_HANDLER',
          message: `Обработчик «${handler}» не найден в Module.bsl.`,
          templateName: tpl.name,
          methodName: method.name,
        });
      }
    }
  }

  return diagnostics;
}

/** Formats routes as a clean copyable Markdown table. */
export function formatRoutesSummary(model: HttpServiceModel): string {
  const lines = [
    `# HTTP-сервис: ${model.name}`,
    '',
    '| Метод | Маршрут | Шаблон | Обработчик |',
    '|---|---|---|---|',
  ];
  for (const tpl of model.urlTemplates) {
    const route = buildEffectiveRoute(model.rootURL, tpl.template);
    if (tpl.methods.length === 0) {
      lines.push(`| — | \`${route}\` | ${tpl.name} | — |`);
      continue;
    }
    for (const method of tpl.methods) {
      lines.push(`| ${method.httpMethod} | \`${route}\` | ${tpl.name}.${method.name} | \`${method.handler || '—'}\` |`);
    }
  }
  return lines.join('\n');
}

function normalizeRouteKey(rawTemplate: string): string {
  let out = '';
  let prevSlash = false;
  let i = 0;
  while (i < rawTemplate.length) {
    const ch = rawTemplate[i];
    if (ch === '{') {
      const close = rawTemplate.indexOf('}', i + 1);
      if (close >= 0) {
        out += '{}';
        prevSlash = false;
        i = close + 1;
        continue;
      }
    }
    if (ch === '/') {
      if (!prevSlash) {
        out += '/';
        prevSlash = true;
      }
    } else {
      out += ch;
      prevSlash = false;
    }
    i += 1;
  }
  if (out.endsWith('/')) {
    out = out.slice(0, -1);
  }
  return out.toLocaleLowerCase('en-US');
}
