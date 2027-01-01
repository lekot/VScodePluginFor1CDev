import { isValid1cIdentifier } from '../utils/xml/designerMetadataXmlHelpers';
import type { TaskDiagnostic, TaskModel } from './taskTypes';

/** Validates Task addressing rules and performs cross-object checks against registers and session parameters. */
export function validateTaskModel(model: TaskModel): TaskDiagnostic[] {
  const diagnostics: TaskDiagnostic[] = [];
  const addressing = model.addressing.trim();
  const mainAttrName = model.mainAddressingAttribute.trim();
  const currentPerformer = model.currentPerformer.trim();
  const ctx = model.workspaceContext;

  let addressingRegName: string | undefined;
  if (addressing) {
    if (addressing.startsWith('InformationRegister.')) {
      const candidate = addressing.slice('InformationRegister.'.length);
      if (isValid1cIdentifier(candidate)) {
        addressingRegName = candidate;
      }
    }
    if (!addressingRegName) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_ADDRESSING_REGISTER',
        message: `Некорректная ссылка на регистр адресации: "${addressing}". Ожидается InformationRegister.<Имя>.`,
        target: model.name,
      });
    }
  }

  let performerParamName: string | undefined;
  if (currentPerformer) {
    if (currentPerformer.startsWith('SessionParameter.')) {
      const candidate = currentPerformer.slice('SessionParameter.'.length);
      if (isValid1cIdentifier(candidate)) {
        performerParamName = candidate;
      }
    }
    if (!performerParamName) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_CURRENT_PERFORMER',
        message: `Некорректный параметр сеанса CurrentPerformer: "${currentPerformer}". Ожидается SessionParameter.<Имя>.`,
        target: model.name,
      });
    }
    if (!mainAttrName) {
      diagnostics.push({
        severity: 'error',
        code: 'CURRENT_PERFORMER_REQUIRES_MAIN_ATTR',
        message: 'При заданном CurrentPerformer необходимо указать MainAddressingAttribute.',
        target: model.name,
      });
    }
  }

  const matchedRegister = addressingRegName
    ? ctx.registers.find((r) => r.name.toLocaleLowerCase('ru-RU') === addressingRegName!.toLocaleLowerCase('ru-RU'))
    : undefined;
  if (addressingRegName && ctx.hasRegistersDir && !matchedRegister) {
    diagnostics.push({
      severity: 'warning',
      code: 'MISSING_ADDRESSING_REGISTER',
      message: `Регистр сведений "${addressing}" не найден в каталоге InformationRegisters.`,
      target: addressing,
    });
  }

  const matchedPerformer = performerParamName
    ? ctx.sessionParameters.find((p) => p.name.toLocaleLowerCase('ru-RU') === performerParamName!.toLocaleLowerCase('ru-RU'))
    : undefined;
  if (performerParamName && ctx.hasSessionParametersDir && !matchedPerformer) {
    diagnostics.push({
      severity: 'warning',
      code: 'MISSING_CURRENT_PERFORMER_PARAM',
      message: `Параметр сеанса "${currentPerformer}" не найден в каталоге SessionParameters.`,
      target: currentPerformer,
    });
  }

  const attrsByKey = new Map<string, (typeof model.addressingAttributes)[number]>();
  const usedDimensions = new Set<string>();

  for (const attr of model.addressingAttributes) {
    const key = attr.name.toLocaleLowerCase('ru-RU');
    if (!isValid1cIdentifier(attr.name)) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_ATTR_NAME',
        message: `Некорректное имя реквизита адресации: "${attr.name}".`,
        target: attr.name,
      });
    } else if (attrsByKey.has(key)) {
      diagnostics.push({
        severity: 'error',
        code: 'DUPLICATE_ATTR_NAME',
        message: `Дублирующееся имя реквизита адресации: "${attr.name}".`,
        target: attr.name,
      });
    } else {
      attrsByKey.set(key, attr);
    }

    if (attr.rawTypes.length === 0) {
      diagnostics.push({
        severity: 'error',
        code: 'EMPTY_ATTR_TYPE',
        message: `Реквизит адресации "${attr.name}" должен иметь хотя бы один тип.`,
        target: attr.name,
      });
    }

    const dimRef = attr.addressingDimension.trim();
    if (!dimRef) {
      continue;
    }
    if (!addressing) {
      diagnostics.push({
        severity: 'error',
        code: 'DIMENSION_REQUIRES_ADDRESSING_REGISTER',
        message: `Реквизит "${attr.name}": указано AddressingDimension, но у задачи не задан регистр Addressing.`,
        target: attr.name,
      });
      continue;
    }
    const parsedDim = parseDimensionRef(dimRef);
    if (!parsedDim) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_ADDRESSING_DIMENSION',
        message: `Реквизит "${attr.name}": некорректный формат AddressingDimension "${dimRef}".`,
        target: attr.name,
      });
      continue;
    }
    if (addressingRegName && parsedDim.registerName.toLocaleLowerCase('ru-RU') !== addressingRegName.toLocaleLowerCase('ru-RU')) {
      diagnostics.push({
        severity: 'error',
        code: 'DIMENSION_REGISTER_MISMATCH',
        message: `Реквизит "${attr.name}": измерение "${dimRef}" относится к другому регистру (ожидается ${addressing}).`,
        target: attr.name,
      });
      continue;
    }
    const dimKey = dimRef.toLocaleLowerCase('ru-RU');
    if (usedDimensions.has(dimKey)) {
      diagnostics.push({
        severity: 'error',
        code: 'DUPLICATE_ADDRESSING_DIMENSION',
        message: `Измерение адресации "${dimRef}" уже привязано к другому реквизиту задачи.`,
        target: attr.name,
      });
    } else {
      usedDimensions.add(dimKey);
    }

    if (matchedRegister) {
      const regDim = matchedRegister.dimensions.find(
        (d) => d.name.toLocaleLowerCase('ru-RU') === parsedDim.dimensionName.toLocaleLowerCase('ru-RU'),
      );
      if (!regDim) {
        diagnostics.push({
          severity: 'error',
          code: 'UNKNOWN_REGISTER_DIMENSION',
          message: `Реквизит "${attr.name}": измерение "${parsedDim.dimensionName}" не найдено в регистре "${matchedRegister.name}".`,
          target: attr.name,
        });
      } else if (regDim.rawTypes.length > 0 && attr.rawTypes.length > 0 && !typesOverlap(attr.rawTypes, regDim.rawTypes)) {
        diagnostics.push({
          severity: 'warning',
          code: 'DIMENSION_TYPE_MISMATCH',
          message: `Реквизит "${attr.name}" (${attr.rawTypes.join(', ')}) не совпадает по типу с измерением "${regDim.name}" (${regDim.rawTypes.join(', ')}).`,
          target: attr.name,
        });
      }
    }
  }

  const mainAttr = mainAttrName ? attrsByKey.get(mainAttrName.toLocaleLowerCase('ru-RU')) : undefined;
  if (mainAttrName && !mainAttr) {
    diagnostics.push({
      severity: 'error',
      code: 'MAIN_ATTR_UNKNOWN',
      message: `Основной реквизит адресации "${mainAttrName}" не найден среди реквизитов задачи.`,
      target: mainAttrName,
    });
  } else if (mainAttr) {
    if (addressing && !mainAttr.addressingDimension.trim()) {
      diagnostics.push({
        severity: 'warning',
        code: 'MAIN_ATTR_WITHOUT_DIMENSION',
        message: `Основной реквизит "${mainAttr.name}" не привязан к измерению регистра адресации.`,
        target: mainAttr.name,
      });
    }
    if (matchedPerformer && matchedPerformer.rawTypes.length > 0 && mainAttr.rawTypes.length > 0
      && !typesOverlap(mainAttr.rawTypes, matchedPerformer.rawTypes)) {
      diagnostics.push({
        severity: 'warning',
        code: 'PERFORMER_TYPE_MISMATCH',
        message: `Тип основного реквизита "${mainAttr.name}" (${mainAttr.rawTypes.join(', ')}) не пересекается с типом "${matchedPerformer.ref}" (${matchedPerformer.rawTypes.join(', ')}).`,
        target: mainAttr.name,
      });
    }
  }

  return diagnostics;
}

function parseDimensionRef(ref: string): { registerName: string; dimensionName: string } | undefined {
  if (!ref.startsWith('InformationRegister.')) {
    return undefined;
  }
  const marker = '.Dimension.';
  const idx = ref.indexOf(marker);
  if (idx < 0) {
    return undefined;
  }
  const registerName = ref.slice('InformationRegister.'.length, idx);
  const dimensionName = ref.slice(idx + marker.length);
  if (!isValid1cIdentifier(registerName) || !isValid1cIdentifier(dimensionName)) {
    return undefined;
  }
  return { registerName, dimensionName };
}

function typesOverlap(left: readonly string[], right: readonly string[]): boolean {
  const rightNorm = new Set(right.map((t) => t.toLocaleLowerCase('ru-RU')));
  return left.some((t) => rightNorm.has(t.toLocaleLowerCase('ru-RU')));
}

/** Builds a plain-text summary of Task addressing rules for clipboard export. */
export function formatTaskAddressingSummary(model: TaskModel): string {
  const lines: string[] = [
    `Task: ${model.name} (${model.format}, ${model.mode})`,
    `Addressing: ${model.addressing || '-'}`,
    `MainAddressingAttribute: ${model.mainAddressingAttribute || '-'}`,
    `CurrentPerformer: ${model.currentPerformer || '-'}`,
    `TaskNumberAutoPrefix: ${model.taskNumberAutoPrefix}`,
    `AddressingAttributes (${model.addressingAttributes.length}):`,
  ];
  for (const attr of model.addressingAttributes) {
    lines.push(`  - ${attr.name}: [${attr.rawTypes.join(', ')}] -> ${attr.addressingDimension || '-'} (${attr.indexing}, ${attr.fillChecking})`);
  }
  return lines.join('\n');
}
