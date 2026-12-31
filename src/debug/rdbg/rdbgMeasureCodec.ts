/**
 * XML encoder/decoder for RDBG performance measurement commands and events.
 * Wire schema matches debugRDBGRequestResponse.xsd / debugMeasure.xsd:
 *   - Request: RDBGSetMeasureModeRequest (cmd=setMeasureMode)
 *   - Event:   DBGUIExtCmdInfoMeasure (inside pingDebugUI response)
 */
import { XMLParser } from 'fast-xml-parser';
import type { RdbgMeasureResultEvent } from './rdbgEvents';
import type {
  RdbgModuleId,
  RdbgPerformanceInfo,
  RdbgPerformanceLine,
  RdbgPerformanceModule,
  RdbgTargetInfo,
} from './rdbgTypes';

const DEFAULT_ALIAS = 'DefAlias';
const NS_RDBG = 'http://v8.1c.ru/8.3/debugger/debugRDBGRequestResponse'; // NOSONAR — XML namespace URI per 1C RDBG XSD, not an HTTP transport URL
const NS_XSI = 'http://www.w3.org/2001/XMLSchema-instance';

const measureParser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: false,
});

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function toNumber(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

/**
 * Encodes RDBGSetMeasureModeRequest.
 * Pass `measureModeSeanceId` (UUID) to start measurement; omit it to stop.
 */
export function encodeSetMeasureMode(
  debugUiId: string,
  measureModeSeanceId?: string,
  infobaseAlias?: string,
): string {
  const alias = infobaseAlias ?? DEFAULT_ALIAS;
  const seanceLine = measureModeSeanceId
    ? `  <rdbg:measureModeSeanceID>${escapeXml(measureModeSeanceId)}</rdbg:measureModeSeanceID>\n`
    : '';
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<request xmlns="${NS_RDBG}" xmlns:rdbg="${NS_RDBG}" xmlns:xsi="${NS_XSI}" xsi:type="rdbg:RDBGSetMeasureModeRequest">\n` +
    `  <rdbg:infoBaseAlias>${escapeXml(alias)}</rdbg:infoBaseAlias>\n` +
    `  <rdbg:idOfDebuggerUI>${escapeXml(debugUiId)}</rdbg:idOfDebuggerUI>\n` +
    seanceLine +
    `</request>`
  );
}

/**
 * Decodes one DBGUIExtCmdInfoMeasure ping result element.
 * Supports both inline `<measure>` and base64-encoded UTF-8 `<measureStr>`.
 */
export function decodeMeasureEvent(
  raw: Record<string, unknown>,
  fallbackTarget: RdbgTargetInfo,
  parseTargetId: (el: Record<string, unknown>) => RdbgTargetInfo,
  parseModuleId: (el: Record<string, unknown>) => RdbgModuleId,
): RdbgMeasureResultEvent | undefined {
  let mainNode = asRecord(raw['measure']);
  if (!mainNode) {
    const encoded = raw['measureStr'];
    if (typeof encoded === 'string' && encoded.trim().length > 0) {
      mainNode = parseBase64MeasureXml(encoded.trim());
    }
  }
  if (!mainNode) {
    return undefined;
  }

  const targetNode = asRecord(mainNode['targetID']);
  const target = targetNode ? parseTargetId(targetNode) : fallbackTarget;
  const modules: RdbgPerformanceModule[] = toArray(mainNode['moduleData'])
    .map((entry) => parsePerformanceModule(entry, parseModuleId))
    .filter((entry): entry is RdbgPerformanceModule => entry !== undefined);

  const measure: RdbgPerformanceInfo = {
    target,
    totalDurability: toNumber(mainNode['totalDurability']),
    totalIndepServerWorkTime: toNumber(mainNode['totalIndepServerWorkTime']),
    performanceFrequency: toNumber(mainNode['performanceFrequency']),
    modules,
  };

  return {
    type: 'measureResult',
    targetId: target.id || fallbackTarget.id,
    measure,
  };
}

function parsePerformanceModule(
  raw: unknown,
  parseModuleId: (el: Record<string, unknown>) => RdbgModuleId,
): RdbgPerformanceModule | undefined {
  const modRecord = asRecord(raw);
  if (!modRecord) {
    return undefined;
  }
  const modIdNode = asRecord(modRecord['moduleID']) ?? {};
  const lines: RdbgPerformanceLine[] = toArray(modRecord['lineInfo'])
    .map((lineRaw) => {
      const line = asRecord(lineRaw);
      if (!line) {
        return undefined;
      }
      return {
        lineNo: toNumber(line['lineNo']),
        frequency: toNumber(line['frequency']),
        durability: toNumber(line['durability']),
        pureDurability: toNumber(line['pureDurability']),
        serverCallSignal: toNumber(line['serverCallSignal']),
      };
    })
    .filter((line): line is RdbgPerformanceLine => line !== undefined);

  return {
    moduleId: parseModuleId(modIdNode),
    lines,
  };
}

function parseBase64MeasureXml(base64: string): Record<string, unknown> | undefined {
  try {
    const xmlText = Buffer.from(base64, 'base64').toString('utf8');
    if (!xmlText.trim().startsWith('<') || !xmlText.includes('>')) {
      return undefined;
    }
    const parsed = measureParser.parse(xmlText) as Record<string, unknown>;
    return asRecord(parsed['PerformanceInfoMain']) ?? asRecord(parsed['measure']);
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
