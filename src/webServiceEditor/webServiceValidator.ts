import { validateElementName } from '../utils/elementNameValidator';
import {
  WEB_SERVICE_DATA_LOCK_MODES,
  WEB_SERVICE_REUSE_SESSIONS_VALUES,
  WEB_SERVICE_TRANSFER_DIRECTIONS,
  type SoapEndpointPreview,
  type WebServiceDiagnostic,
  type WebServiceEditorDocument,
  type WebServiceModel,
  type XdtoTypeRef,
} from './webServiceTypes';

const VALID_REUSE = new Set<string>(WEB_SERVICE_REUSE_SESSIONS_VALUES);
const VALID_LOCK = new Set<string>(WEB_SERVICE_DATA_LOCK_MODES);
const VALID_DIR = new Set<string>(WEB_SERVICE_TRANSFER_DIRECTIONS);
const STANDARD_XDTO_PREFIXES = new Set(['xs', 'xsd', 'v8', 'cfg']);

function trimBoundarySlashes(value: string): string {
  let start = 0;
  while (start < value.length && value[start] === '/') {
    start += 1;
  }
  let end = value.length;
  while (end > start && value[end - 1] === '/') {
    end -= 1;
  }
  return value.slice(start, end);
}

function containsWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      return true;
    }
  }
  return false;
}

function isValidQName(value: string): boolean {
  if (!value || containsWhitespace(value)) {
    return false;
  }
  const colonIdx = value.indexOf(':');
  if (colonIdx === 0 || colonIdx === value.length - 1) {
    return false;
  }
  if (colonIdx > 0 && value.indexOf(':', colonIdx + 1) >= 0) {
    return false;
  }
  return true;
}

/** Builds SOAP endpoint & WSDL preview paths for a 1C WebService descriptor file. */
export function buildSoapEndpointPreview(
  descriptorFileName: string,
  serviceName: string,
): SoapEndpointPreview {
  const cleanFile = trimBoundarySlashes(descriptorFileName.trim());
  const endpoint = cleanFile ? `/ws/${cleanFile}` : '/ws';
  const cleanName = serviceName.trim() || 'WebService';
  return {
    endpoint,
    wsdl: `${endpoint}?wsdl`,
    soap11Port: `${cleanName}Soap`,
    soap12Port: `${cleanName}Soap12`,
  };
}

/** Validates a WebService model for structural and platform constraints. */
export function validateWebServiceModel(
  model: WebServiceModel,
  knownHandlers?: ReadonlySet<string>,
): WebServiceDiagnostic[] {
  const diagnostics: WebServiceDiagnostic[] = [];

  const ns = model.namespace.trim();
  if (!ns) {
    diagnostics.push({
      severity: 'error',
      code: 'EMPTY_NAMESPACE',
      message: 'Пространство имён (Namespace) не может быть пустым.',
    });
  } else if (containsWhitespace(ns)) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_NAMESPACE_WHITESPACE',
      message: 'Пространство имён (Namespace) не должно содержать пробелов.',
    });
  }

  const descriptor = model.descriptorFileName.trim();
  if (!descriptor) {
    diagnostics.push({
      severity: 'error',
      code: 'EMPTY_DESCRIPTOR_FILE',
      message: 'Имя файла дескриптора (DescriptorFileName) не может быть пустым.',
    });
  } else if (!descriptor.toLocaleLowerCase('en-US').endsWith('.1cws')) {
    diagnostics.push({
      severity: 'warning',
      code: 'DESCRIPTOR_EXTENSION',
      message: `Файл дескриптора «${descriptor}» обычно имеет расширение .1cws.`,
    });
  }

  if (!VALID_REUSE.has(model.reuseSessions)) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_REUSE_SESSIONS',
      message: `Недопустимое значение ReuseSessions: «${model.reuseSessions}».`,
    });
  }

  if (!Number.isInteger(model.sessionMaxAge) || model.sessionMaxAge < 0) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_SESSION_MAX_AGE',
      message: 'Время жизни сеанса (SessionMaxAge) должно быть целым числом ≥ 0.',
    });
  }

  const seenPackages = new Set<string>();
  for (const pkg of model.xdtoPackages) {
    const val = pkg.value.trim();
    if (!val) {
      diagnostics.push({
        severity: 'error',
        code: 'EMPTY_XDTO_PACKAGE',
        message: 'Ссылка на XDTO-пакет не может быть пустой.',
      });
      continue;
    }
    const key = val.toLocaleLowerCase('en-US');
    if (seenPackages.has(key)) {
      diagnostics.push({
        severity: 'warning',
        code: 'DUPLICATE_XDTO_PACKAGE',
        message: `Дублирующаяся ссылка на XDTO-пакет «${val}».`,
      });
    } else {
      seenPackages.add(key);
    }
  }

  const seenOpNames = new Set<string>();
  const seenProcedures = new Map<string, string>();

  for (const op of model.operations) {
    const opNameErr = validateElementName(op.name, []);
    if (opNameErr) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_OPERATION_NAME',
        message: `Некорректное имя операции «${op.name}»: ${opNameErr}`,
        operationName: op.name,
      });
    }
    const opKey = op.name.trim().toLocaleLowerCase('ru-RU');
    if (opKey) {
      if (seenOpNames.has(opKey)) {
        diagnostics.push({
          severity: 'error',
          code: 'DUPLICATE_OPERATION_NAME',
          message: `Дублирующееся имя операции «${op.name}».`,
          operationName: op.name,
        });
      }
      seenOpNames.add(opKey);
    }

    if (!VALID_LOCK.has(op.dataLockControlMode)) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_DATA_LOCK_MODE',
        message: `Недопустимый режим блокировки «${op.dataLockControlMode}» в операции «${op.name}».`,
        operationName: op.name,
      });
    }

    validateXdtoTypeRef(diagnostics, op.returnType, {
      required: false,
      emptyCode: 'INVALID_RETURN_TYPE',
      invalidCode: 'INVALID_RETURN_TYPE',
      label: `возвращаемый тип операции «${op.name}»`,
      operationName: op.name,
    });

    const proc = op.procedureName.trim();
    if (!proc) {
      diagnostics.push({
        severity: 'warning',
        code: 'EMPTY_PROCEDURE_NAME',
        message: `Для операции «${op.name}» не задана процедура-обработчик.`,
        operationName: op.name,
      });
    } else if (validateElementName(proc, []) !== null) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_PROCEDURE_NAME',
        message: `Некорректное имя обработчика «${proc}» в операции «${op.name}».`,
        operationName: op.name,
      });
    } else {
      const procKey = proc.toLocaleLowerCase('ru-RU');
      const prevOp = seenProcedures.get(procKey);
      if (prevOp) {
        diagnostics.push({
          severity: 'warning',
          code: 'DUPLICATE_PROCEDURE_NAME',
          message: `Обработчик «${proc}» используется в операциях «${prevOp}» и «${op.name}».`,
          operationName: op.name,
        });
      } else {
        seenProcedures.set(procKey, op.name);
      }
      if (knownHandlers && !knownHandlers.has(procKey)) {
        diagnostics.push({
          severity: 'warning',
          code: 'MISSING_BSL_HANDLER',
          message: `Обработчик «${proc}» не найден в Module.bsl.`,
          operationName: op.name,
        });
      }
    }

    const seenParamNames = new Set<string>();
    for (const param of op.parameters) {
      const pNameErr = validateElementName(param.name, []);
      if (pNameErr) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_PARAMETER_NAME',
          message: `Некорректное имя параметра «${param.name}» в «${op.name}»: ${pNameErr}`,
          operationName: op.name,
          parameterName: param.name,
        });
      }
      const pKey = param.name.trim().toLocaleLowerCase('ru-RU');
      if (pKey) {
        if (seenParamNames.has(pKey)) {
          diagnostics.push({
            severity: 'error',
            code: 'DUPLICATE_PARAMETER_NAME',
            message: `Дублирующийся параметр «${param.name}» в операции «${op.name}».`,
            operationName: op.name,
            parameterName: param.name,
          });
        }
        seenParamNames.add(pKey);
      }
      if (!VALID_DIR.has(param.transferDirection)) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_TRANSFER_DIRECTION',
          message: `Недопустимое направление передачи «${param.transferDirection}» у «${op.name}.${param.name}».`,
          operationName: op.name,
          parameterName: param.name,
        });
      }
      validateXdtoTypeRef(diagnostics, param.valueType, {
        required: true,
        emptyCode: 'EMPTY_PARAMETER_TYPE',
        invalidCode: 'INVALID_PARAMETER_TYPE',
        label: `тип параметра «${op.name}.${param.name}»`,
        operationName: op.name,
        parameterName: param.name,
      });
    }
  }

  return diagnostics;
}

function validateXdtoTypeRef(
  diagnostics: WebServiceDiagnostic[],
  typeRef: XdtoTypeRef,
  ctx: {
    required: boolean;
    emptyCode: string;
    invalidCode: string;
    label: string;
    operationName: string;
    parameterName?: string;
  },
): void {
  const typeName = typeRef.typeName.trim();
  if (!typeName) {
    if (ctx.required) {
      diagnostics.push({
        severity: 'error',
        code: ctx.emptyCode,
        message: `Не указан ${ctx.label}.`,
        operationName: ctx.operationName,
        ...(ctx.parameterName ? { parameterName: ctx.parameterName } : {}),
      });
    }
    return;
  }
  if (!isValidQName(typeName)) {
    diagnostics.push({
      severity: 'error',
      code: ctx.invalidCode,
      message: `Некорректный XDTO-тип «${typeName}» (${ctx.label}).`,
      operationName: ctx.operationName,
      ...(ctx.parameterName ? { parameterName: ctx.parameterName } : {}),
    });
    return;
  }
  const colonIdx = typeName.indexOf(':');
  if (colonIdx > 0) {
    const prefix = typeName.slice(0, colonIdx);
    if (!STANDARD_XDTO_PREFIXES.has(prefix) && !typeRef.xmlnsUri) {
      diagnostics.push({
        severity: 'warning',
        code: 'UNBOUND_TYPE_PREFIX',
        message: `Префикс «${prefix}» в типе «${typeName}» (${ctx.label}) не привязан к xmlns URI.`,
        operationName: ctx.operationName,
        ...(ctx.parameterName ? { parameterName: ctx.parameterName } : {}),
      });
    }
  }
}

/** Formats a WebService or WSReference contract as a concise Markdown table. */
export function formatWebServiceSummary(doc: WebServiceEditorDocument): string {
  if (doc.kind === 'wsReference') {
    const lines = [
      `# WS-ссылка: ${doc.name}`,
      '',
      `- LocationURL: \`${doc.locationURL || '—'}\``,
      `- targetNamespace: \`${doc.targetNamespace || '—'}\``,
      '',
      '## Порты',
      '| Сервис | Порт | SOAP | Адрес |',
      '|---|---|---|---|',
    ];
    for (const port of doc.ports) {
      lines.push(`| ${port.serviceName} | ${port.portName} | ${port.soapVersion} | \`${port.address || '—'}\` |`);
    }
    lines.push('', '## Операции', '| PortType | Операция | Input | Output | Faults |', '|---|---|---|---|---|');
    for (const op of doc.operations) {
      lines.push(`| ${op.portType} | ${op.name} | \`${op.inputMessage || '—'}\` | \`${op.outputMessage || '—'}\` | ${op.faults.join(', ') || '—'} |`);
    }
    return lines.join('\n');
  }

  const preview = buildSoapEndpointPreview(doc.descriptorFileName, doc.name);
  const lines = [
    `# Web-сервис: ${doc.name}`,
    '',
    `- Namespace: \`${doc.namespace || '—'}\``,
    `- Endpoint: \`${preview.endpoint}\` (WSDL: \`${preview.wsdl}\`)`,
    '',
    '| Операция | Возврат | Параметры | Обработчик |',
    '|---|---|---|---|',
  ];
  for (const op of doc.operations) {
    const params = op.parameters.map((p) => `${p.name}: ${p.valueType.typeName} (${p.transferDirection})`).join(', ');
    lines.push(`| ${op.name} | \`${op.returnType.typeName || 'void'}\` | ${params || '—'} | \`${op.procedureName || '—'}\` |`);
  }
  return lines.join('\n');
}
