import {
  EDS_DATA_LOCK_MODES,
  EDS_ISOLATION_LEVELS,
  EDS_TABLE_DATA_TYPES,
  EDS_TABLE_TYPES,
  type ExternalDataSourceDiagnostic,
  type ExternalDataSourceModel,
  type ExternalDataSourceTableModel,
} from './externalDataSourceTypes';

const VALID_LOCK_MODES = new Set<string>(EDS_DATA_LOCK_MODES);
const VALID_TABLE_TYPES = new Set<string>(EDS_TABLE_TYPES);
const VALID_TABLE_DATA_TYPES = new Set<string>(EDS_TABLE_DATA_TYPES);
const VALID_ISOLATION_LEVELS = new Set<string>(EDS_ISOLATION_LEVELS);

/** Linear-time 1C metadata identifier check (ASCII + Cyrillic letters, digits, underscore). */
export function isValid1cIdentifier(name: string): boolean {
  if (name.length === 0) {
    return false;
  }
  const first = name.charCodeAt(0);
  if (!isIdentStartChar(first)) {
    return false;
  }
  for (let i = 1; i < name.length; i += 1) {
    const code = name.charCodeAt(i);
    if (!isIdentStartChar(code) && !(code >= 0x30 && code <= 0x39)) {
      return false;
    }
  }
  return true;
}

function isIdentStartChar(code: number): boolean {
  return code === 0x5f // _
    || (code >= 0x41 && code <= 0x5a) // A-Z
    || (code >= 0x61 && code <= 0x7a) // a-z
    || (code >= 0x410 && code <= 0x44f) // А-я
    || code === 0x401 // Ё
    || code === 0x451; // ё
}

/** Validates an ExternalDataSource model against 1C platform constraints and Designer/EDT rules. */
export function validateExternalDataSourceModel(
  model: ExternalDataSourceModel,
): ExternalDataSourceDiagnostic[] {
  const diagnostics: ExternalDataSourceDiagnostic[] = [];

  if (!isValid1cIdentifier(model.name)) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_SOURCE_NAME',
      message: `Некорректное имя внешнего источника данных: "${model.name}".`,
      target: model.name,
    });
  }
  if (!VALID_LOCK_MODES.has(model.dataLockControlMode)) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_LOCK_MODE',
      message: `Недопустимый режим управления блокировкой данных: "${model.dataLockControlMode}".`,
      target: model.name,
    });
  }

  const seenTables = new Set<string>();
  for (const table of model.tables) {
    validateTable(table, seenTables, diagnostics);
  }

  const seenFunctions = new Set<string>();
  for (const fn of model.functions) {
    const key = fn.name.toLocaleLowerCase('ru-RU');
    if (!isValid1cIdentifier(fn.name)) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_FUNCTION_NAME',
        message: `Некорректное имя функции: "${fn.name}".`,
        target: `Function.${fn.name}`,
      });
    } else if (seenFunctions.has(key)) {
      diagnostics.push({
        severity: 'error',
        code: 'DUPLICATE_FUNCTION_NAME',
        message: `Дублирующееся имя функции: "${fn.name}".`,
        target: `Function.${fn.name}`,
      });
    } else {
      seenFunctions.add(key);
    }
    if (!fn.expressionInDataSource.trim()) {
      diagnostics.push({
        severity: 'warning',
        code: 'FUNCTION_TARGET_EMPTY',
        message: `Функция "${fn.name}": не задано ExpressionInDataSource.`,
        target: `Function.${fn.name}`,
      });
    }
  }

  if (model.unrepresentableItems.length > 0) {
    diagnostics.push({
      severity: 'warning',
      code: 'UNREPRESENTABLE_ITEMS_PRESERVED',
      message: `Обнаружено непредставимых/сложных элементов: ${model.unrepresentableItems.length} (сохраняются в XML без изменений).`,
      target: model.name,
    });
  }

  return diagnostics;
}

function validateTable(
  table: ExternalDataSourceTableModel,
  seenTables: Set<string>,
  diagnostics: ExternalDataSourceDiagnostic[],
): void {
  const target = `Table.${table.name}`;
  const key = table.name.toLocaleLowerCase('ru-RU');

  if (!isValid1cIdentifier(table.name)) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_TABLE_NAME',
      message: `Некорректное имя таблицы: "${table.name}".`,
      target,
    });
  } else if (seenTables.has(key)) {
    diagnostics.push({
      severity: 'error',
      code: 'DUPLICATE_TABLE_NAME',
      message: `Дублирующееся имя таблицы: "${table.name}".`,
      target,
    });
  } else {
    seenTables.add(key);
  }

  if (!VALID_TABLE_TYPES.has(table.tableType)) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_TABLE_TYPE',
      message: `Таблица "${table.name}": недопустимый TableType "${table.tableType}".`,
      target,
    });
  }
  if (!VALID_TABLE_DATA_TYPES.has(table.tableDataType)) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_TABLE_DATA_TYPE',
      message: `Таблица "${table.name}": недопустимый TableDataType "${table.tableDataType}".`,
      target,
    });
  }
  if (!VALID_ISOLATION_LEVELS.has(table.transactionsIsolationLevel)) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_ISOLATION_LEVEL',
      message: `Таблица "${table.name}": недопустимый уровень изоляции транзакций "${table.transactionsIsolationLevel}".`,
      target,
    });
  }
  if (!VALID_LOCK_MODES.has(table.dataLockControlMode)) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_LOCK_MODE',
      message: `Таблица "${table.name}": недопустимый режим блокировки "${table.dataLockControlMode}".`,
      target,
    });
  }

  if (table.missingFile) {
    diagnostics.push({
      severity: 'warning',
      code: 'MISSING_TABLE_FILE',
      message: `Таблица "${table.name}": файл Tables/${table.name}.xml отсутствует на диске.`,
      target,
    });
    return;
  }

  if (table.tableType === 'Table') {
    if (!table.nameInDataSource.trim()) {
      diagnostics.push({
        severity: 'error',
        code: 'TABLE_NAME_IN_SOURCE_REQUIRED',
        message: `Таблица "${table.name}": необходимо указать NameInDataSource.`,
        target,
      });
    }
    if (table.expressionInDataSource.trim()) {
      diagnostics.push({
        severity: 'warning',
        code: 'TABLE_EXPRESSION_UNUSED',
        message: `Таблица "${table.name}": ExpressionInDataSource задано для TableType="Table".`,
        target,
      });
    }
  } else if (table.tableType === 'Expression' && !table.expressionInDataSource.trim()) {
    diagnostics.push({
      severity: 'error',
      code: 'TABLE_EXPRESSION_REQUIRED',
      message: `Таблица "${table.name}": для TableType="Expression" требуется ExpressionInDataSource.`,
      target,
    });
  }

  const fieldNames = new Set<string>();
  const sourceFieldNames = new Set<string>();
  for (const field of table.fields) {
    const fieldTarget = `${target}.Field.${field.name}`;
    const fieldKey = field.name.toLocaleLowerCase('ru-RU');
    if (!isValid1cIdentifier(field.name)) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_FIELD_NAME',
        message: `Таблица "${table.name}": некорректное имя поля "${field.name}".`,
        target: fieldTarget,
      });
    } else if (fieldNames.has(fieldKey)) {
      diagnostics.push({
        severity: 'error',
        code: 'DUPLICATE_FIELD_NAME',
        message: `Таблица "${table.name}": дублирующееся поле "${field.name}".`,
        target: fieldTarget,
      });
    } else {
      fieldNames.add(fieldKey);
    }

    const srcName = field.nameInDataSource.trim();
    if (!srcName) {
      diagnostics.push({
        severity: 'error',
        code: 'FIELD_NAME_IN_SOURCE_REQUIRED',
        message: `Поле "${table.name}.${field.name}": необходимо указать NameInDataSource.`,
        target: fieldTarget,
      });
    } else {
      const srcKey = srcName.toLocaleLowerCase('en-US');
      if (sourceFieldNames.has(srcKey)) {
        diagnostics.push({
          severity: 'warning',
          code: 'DUPLICATE_FIELD_SOURCE_NAME',
          message: `Таблица "${table.name}": повторяется NameInDataSource "${srcName}".`,
          target: fieldTarget,
        });
      } else {
        sourceFieldNames.add(srcKey);
      }
    }

    if (field.type.kind === 'simple') {
      if (field.type.primitiveType === 'xs:string' && (field.type.stringLength ?? 0) < 0) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_STRING_LENGTH',
          message: `Поле "${table.name}.${field.name}": длина строки не может быть отрицательной.`,
          target: fieldTarget,
        });
      }
      if (field.type.primitiveType === 'xs:decimal') {
        const digits = field.type.numberDigits ?? 10;
        const fraction = field.type.numberFractionDigits ?? 0;
        if (digits < 1 || digits > 38) {
          diagnostics.push({
            severity: 'error',
            code: 'INVALID_NUMBER_DIGITS',
            message: `Поле "${table.name}.${field.name}": разрядность числа должна быть от 1 до 38.`,
            target: fieldTarget,
          });
        }
        if (fraction < 0 || fraction > digits) {
          diagnostics.push({
            severity: 'error',
            code: 'INVALID_NUMBER_FRACTION',
            message: `Поле "${table.name}.${field.name}": точность дробной части должна быть от 0 до ${digits}.`,
            target: fieldTarget,
          });
        }
      }
    }
  }

  if (table.tableDataType === 'ObjectData' && table.keyFields.length === 0) {
    diagnostics.push({
      severity: 'error',
      code: 'OBJECT_DATA_REQUIRES_KEY_FIELDS',
      message: `Таблица "${table.name}": для TableDataType="ObjectData" требуется хотя бы одно ключевое поле.`,
      target,
    });
  }
  for (const keyField of table.keyFields) {
    if (!fieldNames.has(keyField.toLocaleLowerCase('ru-RU'))) {
      diagnostics.push({
        severity: 'error',
        code: 'UNKNOWN_KEY_FIELD',
        message: `Таблица "${table.name}": ключевое поле "${keyField}" отсутствует среди полей таблицы.`,
        target,
      });
    }
  }
  if (table.presentationField.trim() && !fieldNames.has(table.presentationField.trim().toLocaleLowerCase('ru-RU'))) {
    diagnostics.push({
      severity: 'error',
      code: 'UNKNOWN_PRESENTATION_FIELD',
      message: `Таблица "${table.name}": поле представления "${table.presentationField}" не найдено.`,
      target,
    });
  }
  if (table.parentField.trim() && !fieldNames.has(table.parentField.trim().toLocaleLowerCase('ru-RU'))) {
    diagnostics.push({
      severity: 'error',
      code: 'UNKNOWN_PARENT_FIELD',
      message: `Таблица "${table.name}": поле родителя "${table.parentField}" не найдено.`,
      target,
    });
  }
}

/** Builds a plain-text schema and Designer↔EDT mapping summary suitable for clipboard export. */
export function formatExternalDataSourceSummary(model: ExternalDataSourceModel): string {
  const lines: string[] = [
    `ExternalDataSource: ${model.name} (${model.format}, ${model.mode})`,
    `DataLockControlMode: ${model.dataLockControlMode}`,
    `Tables (${model.tables.length}):`,
  ];
  for (const table of model.tables) {
    const keys = table.keyFields.length > 0 ? table.keyFields.join(', ') : '-';
    lines.push(`  - ${table.name} [${table.tableType}/${table.tableDataType}] src=${table.nameInDataSource || table.expressionInDataSource} keys=[${keys}] fields=${table.fields.length}`);
    for (const field of table.fields) {
      const typeLabel = field.type.kind === 'simple'
        ? (field.type.primitiveType ?? 'xs:string')
        : `unrepresentable(${field.type.rawTypes.join('|')})`;
      lines.push(`      * ${field.name}: ${typeLabel} (src=${field.nameInDataSource})`);
    }
  }
  if (model.functions.length > 0) {
    lines.push(`Functions (${model.functions.length}):`);
    for (const fn of model.functions) {
      lines.push(`  - ${fn.name} (expr=${fn.expressionInDataSource})`);
    }
  }
  if (model.unrepresentableItems.length > 0) {
    lines.push(`Unrepresentable/Preserved (${model.unrepresentableItems.length}):`);
    for (const item of model.unrepresentableItems) {
      lines.push(`  ! [${item.kind}] ${item.location}: ${item.reason}`);
    }
  }
  return lines.join('\n');
}
