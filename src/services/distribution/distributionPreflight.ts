import * as fs from 'fs/promises';
import * as path from 'path';
import {
  parseXmlDocument,
  type XmlDocument,
  type XmlElement,
} from '../../compareMerge/xml/xmlDom';
import type {
  BuildDistributionFilesOptions,
  ConfigurationXmlMetadata,
  DistributionCfuSkippedReason,
  DistributionFailedErrorCode,
} from './distributionTypes';

export interface PreparedDistributionPlan {
  readonly sourceKind: 'xmlDirectory' | 'infobase';
  readonly resolvedSourcePath?: string;
  readonly cfFilePath?: string;
  readonly requestedCfuFilePath?: string;
  readonly effectiveCfuFilePath?: string;
  readonly cfuSkippedReason?: DistributionCfuSkippedReason;
  readonly warning?: string;
  readonly previousCfPaths: readonly string[];
  readonly previousXmlDirectories: readonly string[];
  readonly previousVersions: readonly string[];
  readonly metadata?: ConfigurationXmlMetadata;
}

export type PrepareDistributionPlanResult =
  | { readonly ok: true; readonly plan: PreparedDistributionPlan }
  | {
      readonly ok: false;
      readonly code: DistributionFailedErrorCode;
      readonly message: string;
    };

export type InspectConfigurationXmlResult =
  | { readonly ok: true; readonly metadata: ConfigurationXmlMetadata }
  | { readonly ok: false; readonly message: string };

export interface ClassifiedConfiguratorError {
  readonly code: DistributionFailedErrorCode;
  readonly message: string;
}

const KNOWN_PLATFORM_ERRORS: readonly {
  readonly pattern: RegExp;
  readonly code: DistributionFailedErrorCode;
  readonly message: string;
}[] = [
  {
    pattern: /Для создания файлов требуется заполненное свойство Поставщик/iu,
    code: 'DISTRIBUTION_VENDOR_MISSING',
    message: 'Для создания файлов поставки требуется заполненное свойство «Поставщик» (Vendor) у конфигурации.',
  },
  {
    pattern: /Для создания файлов требуется обновить конфигурацию базы данных/iu,
    code: 'DISTRIBUTION_DB_UPDATE_REQUIRED',
    message: 'В информационной базе есть неприменённые изменения конфигурации. Обновите конфигурацию БД вручную и повторите сборку.',
  },
  {
    pattern: /Неверная конфигурация для обновления/iu,
    code: 'DISTRIBUTION_PREVIOUS_CF_INVALID',
    message: 'Платформа отклонила файл предыдущей версии .cf. Для ключа -f подходят только файлы поставки .cf (/CreateDistributionFiles -cffile), а не дампы из /DumpCfg или ibcmd.',
  },
];

/** Maps known 1C Designer /CreateDistributionFiles diagnostics to typed error codes. */
export function classifyDistributionConfiguratorError(log: string): ClassifiedConfiguratorError | undefined {
  for (const item of KNOWN_PLATFORM_ERRORS) {
    if (item.pattern.test(log)) {
      return { code: item.code, message: item.message };
    }
  }
  return undefined;
}

/** Reads Name, Vendor, and Version directly from Configuration.xml in a Designer XML directory. */
export async function inspectConfigurationXmlMetadata(
  directoryPath: string
): Promise<InspectConfigurationXmlResult> {
  const resolvedDir = path.resolve(directoryPath);
  const configXmlPath = path.join(resolvedDir, 'Configuration.xml');
  let rawText: string;
  try {
    rawText = await fs.readFile(configXmlPath, 'utf8');
  } catch {
    return {
      ok: false,
      message: `В каталоге не найден файл Configuration.xml: ${resolvedDir}`,
    };
  }
  const normalized = rawText.replace(/^\uFEFF/, '');
  let document: XmlDocument;
  try {
    document = parseXmlDocument(normalized);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      message: `Не удалось разобрать Configuration.xml (${configXmlPath}): ${detail}`,
    };
  }
  const configuration = document.root.localName === 'MetaDataObject'
    ? findChildElement(document.root, 'Configuration')
    : undefined;
  const properties = configuration ? findChildElement(configuration, 'Properties') : undefined;
  if (!properties) {
    return {
      ok: false,
      message: `Файл Configuration.xml не содержит узел Configuration/Properties: ${configXmlPath}`,
    };
  }
  return {
    ok: true,
    metadata: {
      name: readChildTextProperty(properties, 'Name'),
      vendor: readChildTextProperty(properties, 'Vendor'),
      version: readChildTextProperty(properties, 'Version'),
    },
  };
}

/** Validates outputs, source, and previous versions before launching 1cv8. */
export async function prepareDistributionPlan(
  options: BuildDistributionFilesOptions
): Promise<PrepareDistributionPlanResult> {
  const rawCf = options.cfFilePath?.trim();
  const rawCfu = options.cfuFilePath?.trim();
  if (!rawCf && !rawCfu) {
    return fail('DISTRIBUTION_OUTPUT_MISSING', 'Укажите хотя бы один выходной файл: .cf поставки и/или .cfu обновления.');
  }

  const cfFilePath = rawCf ? path.resolve(rawCf) : undefined;
  const requestedCfuFilePath = rawCfu ? path.resolve(rawCfu) : undefined;

  if (cfFilePath && path.extname(cfFilePath).toLocaleLowerCase() !== '.cf') {
    return fail('DISTRIBUTION_OUTPUT_CONFLICT', `Файл поставки должен иметь расширение .cf: ${cfFilePath}`);
  }
  if (requestedCfuFilePath && path.extname(requestedCfuFilePath).toLocaleLowerCase() !== '.cfu') {
    return fail('DISTRIBUTION_OUTPUT_CONFLICT', `Файл обновления должен иметь расширение .cfu: ${requestedCfuFilePath}`);
  }
  if (cfFilePath && requestedCfuFilePath && canonicalKey(cfFilePath) === canonicalKey(requestedCfuFilePath)) {
    return fail('DISTRIBUTION_OUTPUT_CONFLICT', 'Пути для .cf и .cfu не должны совпадать.');
  }
  const outputDirCheck = await ensureNotExistingDirectory(cfFilePath, requestedCfuFilePath);
  if (outputDirCheck) {
    return outputDirCheck;
  }

  const sourceCheck = await validateSource(options);
  if (!sourceCheck.ok) {
    return sourceCheck;
  }

  const previousCheck = await collectPreviousInputs(options, cfFilePath);
  if (!previousCheck.ok) {
    return previousCheck;
  }

  const { previousCfPaths, previousXmlDirectories, previousVersions } = previousCheck;
  const totalPrevious = previousCfPaths.length + previousXmlDirectories.length + previousVersions.length;

  let effectiveCfuFilePath = requestedCfuFilePath;
  let cfuSkippedReason: DistributionCfuSkippedReason | undefined;
  let warning: string | undefined;

  if (requestedCfuFilePath && totalPrevious === 0) {
    if (!cfFilePath) {
      return fail(
        'DISTRIBUTION_PREVIOUS_REQUIRED',
        'Для формирования только файла обновления (.cfu) укажите хотя бы одну предыдущую версию (.cf, папку с .cf, XML-каталог или номер версии).'
      );
    }
    effectiveCfuFilePath = undefined;
    cfuSkippedReason = 'NO_PREVIOUS_VERSIONS';
    warning = 'Предыдущие файлы поставки (.cf) не найдены — сформирован только полный файл поставки (.cf), создание .cfu пропущено.';
  }

  if (sourceCheck.metadata) {
    if (!sourceCheck.metadata.vendor) {
      return fail(
        'DISTRIBUTION_VENDOR_MISSING',
        'В Configuration.xml не заполнено свойство <Vendor> («Поставщик»), обязательное для создания файлов поставки.'
      );
    }
    if (effectiveCfuFilePath && !sourceCheck.metadata.version) {
      return fail(
        'DISTRIBUTION_VERSION_MISSING',
        'В Configuration.xml не заполнено свойство <Version> («Версия»), необходимое для формирования файла обновления (.cfu).'
      );
    }
  }

  return {
    ok: true,
    plan: {
      sourceKind: options.source.kind,
      ...(sourceCheck.resolvedSourcePath ? { resolvedSourcePath: sourceCheck.resolvedSourcePath } : {}),
      ...(cfFilePath ? { cfFilePath } : {}),
      ...(requestedCfuFilePath ? { requestedCfuFilePath } : {}),
      ...(effectiveCfuFilePath ? { effectiveCfuFilePath } : {}),
      ...(cfuSkippedReason ? { cfuSkippedReason } : {}),
      ...(warning ? { warning } : {}),
      previousCfPaths,
      previousXmlDirectories,
      previousVersions,
      ...(sourceCheck.metadata ? { metadata: sourceCheck.metadata } : {}),
    },
  };
}

async function ensureNotExistingDirectory(
  cfFilePath: string | undefined,
  cfuFilePath: string | undefined
): Promise<{ readonly ok: false; readonly code: DistributionFailedErrorCode; readonly message: string } | undefined> {
  for (const candidate of [cfFilePath, cfuFilePath]) {
    if (!candidate) {
      continue;
    }
    try {
      const stat = await fs.stat(candidate);
      if (stat.isDirectory()) {
        return fail('DISTRIBUTION_OUTPUT_CONFLICT', `Указанный путь является каталогом, а не файлом: ${candidate}`);
      }
    } catch {
      // Destination file does not exist yet, which is valid.
    }
  }
  return undefined;
}

async function validateSource(options: BuildDistributionFilesOptions): Promise<
  | { readonly ok: true; readonly resolvedSourcePath?: string; readonly metadata?: ConfigurationXmlMetadata }
  | { readonly ok: false; readonly code: DistributionFailedErrorCode; readonly message: string }
> {
  if (options.source.kind === 'xmlDirectory') {
    const rawDir = options.source.directoryPath.trim();
    if (!rawDir) {
      return fail('DISTRIBUTION_SOURCE_INVALID', 'Не указан каталог XML-конфигурации.');
    }
    const resolvedDir = path.resolve(rawDir);
    try {
      const stat = await fs.stat(resolvedDir);
      if (!stat.isDirectory()) {
        return fail('DISTRIBUTION_SOURCE_INVALID', `Путь источника не является каталогом: ${resolvedDir}`);
      }
    } catch {
      return fail('DISTRIBUTION_SOURCE_INVALID', `Каталог XML-конфигурации не найден: ${resolvedDir}`);
    }
    const inspected = await inspectConfigurationXmlMetadata(resolvedDir);
    if (!inspected.ok) {
      return fail('DISTRIBUTION_SOURCE_INVALID', inspected.message);
    }
    return { ok: true, resolvedSourcePath: resolvedDir, metadata: inspected.metadata };
  }

  const entry = options.source.entry;
  if (entry.type === 'file') {
    if (!entry.filePath?.trim()) {
      return fail('DISTRIBUTION_SOURCE_INVALID', 'У файловой информационной базы не указан путь к каталогу.');
    }
    return { ok: true };
  }
  if (entry.type === 'server') {
    if (!entry.server?.trim() || !entry.database?.trim()) {
      return fail('DISTRIBUTION_SOURCE_INVALID', 'У серверной информационной базы не указаны сервер или имя базы.');
    }
    return { ok: true };
  }
  return fail('DISTRIBUTION_SOURCE_INVALID', 'Сборка поставки поддерживается только для файловых и серверных ИБ.');
}

async function collectPreviousInputs(
  options: BuildDistributionFilesOptions,
  targetCfFilePath: string | undefined
): Promise<
  | {
      readonly ok: true;
      readonly previousCfPaths: string[];
      readonly previousXmlDirectories: string[];
      readonly previousVersions: string[];
    }
  | { readonly ok: false; readonly code: DistributionFailedErrorCode; readonly message: string }
> {
  const cfSeen = new Set<string>();
  const previousCfPaths: string[] = [];
  const targetCfRealKey = targetCfFilePath ? await realOrCanonicalKey(targetCfFilePath) : undefined;

  for (const rawItem of options.previousCfPaths ?? []) {
    const trimmed = rawItem.trim();
    if (!trimmed) {
      return fail('DISTRIBUTION_PREVIOUS_INVALID', 'Путь к предыдущему файлу .cf не должен быть пустым.');
    }
    const resolved = path.resolve(trimmed);
    if (path.extname(resolved).toLocaleLowerCase() !== '.cf') {
      return fail('DISTRIBUTION_PREVIOUS_INVALID', `Предыдущая версия должна быть файлом .cf: ${resolved}`);
    }
    try {
      const stat = await fs.stat(resolved);
      if (!stat.isFile()) {
        return fail('DISTRIBUTION_PREVIOUS_INVALID', `Предыдущая версия не является файлом: ${resolved}`);
      }
    } catch {
      return fail('DISTRIBUTION_PREVIOUS_INVALID', `Файл предыдущей версии .cf не найден: ${resolved}`);
    }
    const key = await realOrCanonicalKey(resolved);
    if (!cfSeen.has(key)) {
      cfSeen.add(key);
      previousCfPaths.push(resolved);
    }
  }

  const rawPrevDir = options.previousCfDirectory?.trim();
  if (rawPrevDir) {
    const resolvedDir = path.resolve(rawPrevDir);
    let dirents;
    try {
      dirents = await fs.readdir(resolvedDir, { withFileTypes: true });
    } catch {
      return fail('DISTRIBUTION_PREVIOUS_INVALID', `Каталог предыдущих файлов поставки (.cf) не найден: ${resolvedDir}`);
    }
    const candidates = dirents
      .filter((entry) => entry.isFile() && path.extname(entry.name).toLocaleLowerCase() === '.cf')
      .map((entry) => path.join(resolvedDir, entry.name))
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' }));

    for (const candidate of candidates) {
      const key = await realOrCanonicalKey(candidate);
      if (targetCfRealKey && key === targetCfRealKey) {
        continue;
      }
      if (!cfSeen.has(key)) {
        cfSeen.add(key);
        previousCfPaths.push(candidate);
      }
    }
  }

  const xmlSeen = new Set<string>();
  const previousXmlDirectories: string[] = [];
  for (const rawDir of options.previousXmlDirectories ?? []) {
    const trimmed = rawDir.trim();
    if (!trimmed) {
      return fail('DISTRIBUTION_PREVIOUS_INVALID', 'Путь к предыдущему XML-каталогу не должен быть пустым.');
    }
    const resolved = path.resolve(trimmed);
    const inspected = await inspectConfigurationXmlMetadata(resolved);
    if (!inspected.ok) {
      return fail('DISTRIBUTION_PREVIOUS_INVALID', inspected.message);
    }
    if (!inspected.metadata.vendor) {
      return fail(
        'DISTRIBUTION_PREVIOUS_INVALID',
        `В предыдущем XML-каталоге не заполнено свойство <Vendor>: ${resolved}`
      );
    }
    const key = await realOrCanonicalKey(resolved);
    if (!xmlSeen.has(key)) {
      xmlSeen.add(key);
      previousXmlDirectories.push(resolved);
    }
  }

  const versionSeen = new Set<string>();
  const previousVersions: string[] = [];
  for (const rawVersion of options.previousVersions ?? []) {
    const trimmed = rawVersion.trim();
    if (!trimmed) {
      return fail('DISTRIBUTION_PREVIOUS_INVALID', 'Номер предыдущей версии не должен быть пустым.');
    }
    if (!versionSeen.has(trimmed)) {
      versionSeen.add(trimmed);
      previousVersions.push(trimmed);
    }
  }

  if (previousVersions.length > 0 && options.source.kind !== 'infobase') {
    return fail(
      'DISTRIBUTION_PREVIOUS_INVALID',
      'Указание предыдущих версий по номеру (-v) поддерживается только при сборке из существующей информационной базы.'
    );
  }

  return { ok: true, previousCfPaths, previousXmlDirectories, previousVersions };
}

function findChildElement(parent: XmlElement, localName: string): XmlElement | undefined {
  for (const child of parent.children) {
    if (child.kind === 'element' && child.localName === localName) {
      return child;
    }
  }
  return undefined;
}

function readChildTextProperty(parent: XmlElement, localName: string): string {
  const element = findChildElement(parent, localName);
  if (!element) {
    return '';
  }
  let text = '';
  for (const child of element.children) {
    if (child.kind === 'text' || child.kind === 'cdata') {
      text += child.text;
    }
  }
  return text.trim();
}

function canonicalKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLocaleLowerCase() : resolved;
}

async function realOrCanonicalKey(filePath: string): Promise<string> {
  try {
    const real = await fs.realpath(filePath);
    return canonicalKey(real);
  } catch {
    return canonicalKey(filePath);
  }
}

function fail(code: DistributionFailedErrorCode, message: string): {
  readonly ok: false;
  readonly code: DistributionFailedErrorCode;
  readonly message: string;
} {
  return { ok: false, code, message };
}
