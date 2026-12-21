import * as vscode from 'vscode';

import type { CustomMetadataPair } from './domain/compareContracts';
import type { PairPickCandidate } from './customPairing';

const METADATA_TYPE_LABELS: Readonly<Record<string, string>> = {
  AccumulationRegister: 'Регистр накопления',
  AccountingRegister: 'Регистр бухгалтерии',
  CalculationRegister: 'Регистр расчёта',
  BusinessProcess: 'Бизнес-процесс',
  Catalog: 'Справочник',
  ChartOfAccounts: 'План счетов',
  ChartOfCalculationTypes: 'План видов расчёта',
  ChartOfCharacteristicTypes: 'План видов характеристик',
  CommonAttribute: 'Общий реквизит',
  CommonCommand: 'Общая команда',
  CommonForm: 'Общая форма',
  CommonModule: 'Общий модуль',
  CommonPicture: 'Общая картинка',
  CommonTemplate: 'Общий макет',
  CommandGroup: 'Группа команд',
  Constant: 'Константа',
  DataProcessor: 'Обработка',
  DefinedType: 'Определяемый тип',
  Document: 'Документ',
  DocumentJournal: 'Журнал документов',
  DocumentNumerator: 'Нумератор документов',
  Enum: 'Перечисление',
  EventSubscription: 'Подписка на событие',
  ExchangePlan: 'План обмена',
  ExternalDataSource: 'Внешний источник данных',
  FilterCriterion: 'Критерий отбора',
  FunctionalOption: 'Функциональная опция',
  FunctionalOptionsParameter: 'Параметр функциональных опций',
  HTTPService: 'HTTP-сервис',
  InformationRegister: 'Регистр сведений',
  IntegrationService: 'Сервис интеграции',
  Interface: 'Интерфейс',
  Language: 'Язык',
  Report: 'Отчёт',
  Role: 'Роль',
  ScheduledJob: 'Регламентное задание',
  Sequence: 'Последовательность',
  SessionParameter: 'Параметр сеанса',
  SettingsStorage: 'Хранилище настроек',
  Style: 'Стиль',
  StyleItem: 'Элемент стиля',
  Subsystem: 'Подсистема',
  Task: 'Задача',
  WebService: 'Web-сервис',
  WSReference: 'WS-ссылка',
  XDTOPackage: 'XDTO-пакет',
};

interface PairQuickPickItem extends vscode.QuickPickItem {
  candidate: PairPickCandidate;
}

export async function pickCustomMetadataPair(input: {
  leftCandidates: readonly PairPickCandidate[];
  rightCandidates: readonly PairPickCandidate[];
  presetLeft?: string;
  presetRight?: string;
}): Promise<CustomMetadataPair | undefined> {
  let left = input.presetLeft
    ? input.leftCandidates.find((candidate) => candidate.qualifiedName === input.presetLeft)
    : undefined;
  let right = input.presetRight
    ? input.rightCandidates.find((candidate) => candidate.qualifiedName === input.presetRight)
    : undefined;

  if (!left && !right) {
    const pickedLeft = await vscode.window.showQuickPick(
      toItems(input.leftCandidates),
      {
        title: 'Ручное сопоставление (шаг 1 из 2)',
        placeHolder: 'Выберите объект в приёмнике (слева)',
        matchOnDescription: true,
      }
    );
    if (!pickedLeft) {
      return undefined;
    }
    left = pickedLeft.candidate;
  }

  if (left && !right) {
    const compatible = input.rightCandidates.filter((candidate) => candidate.metadataType === left!.metadataType);
    const pickedRight = await vscode.window.showQuickPick(
      toItems(compatible),
      {
        title: `Ручное сопоставление для ${left.qualifiedName}`,
        placeHolder: `Выберите объект типа «${typeLabel(left.metadataType)}» в источнике (справа)`,
        matchOnDescription: true,
      }
    );
    if (!pickedRight) {
      return undefined;
    }
    right = pickedRight.candidate;
  } else if (right && !left) {
    const compatible = input.leftCandidates.filter((candidate) => candidate.metadataType === right!.metadataType);
    const pickedLeft = await vscode.window.showQuickPick(
      toItems(compatible),
      {
        title: `Ручное сопоставление для ${right.qualifiedName}`,
        placeHolder: `Выберите объект типа «${typeLabel(right.metadataType)}» в приёмнике (слева)`,
        matchOnDescription: true,
      }
    );
    if (!pickedLeft) {
      return undefined;
    }
    left = pickedLeft.candidate;
  }

  if (!left || !right || left.metadataType !== right.metadataType) {
    return undefined;
  }
  return {
    leftQualifiedName: left.qualifiedName,
    rightQualifiedName: right.qualifiedName,
  };
}

function toItems(candidates: readonly PairPickCandidate[]): PairQuickPickItem[] {
  return candidates.map((candidate) => ({
    label: shortName(candidate.qualifiedName),
    description: typeLabel(candidate.metadataType),
    detail: candidate.qualifiedName,
    candidate,
  }));
}

function shortName(qualifiedName: string): string {
  const dot = qualifiedName.indexOf('.');
  return dot >= 0 ? qualifiedName.slice(dot + 1) : qualifiedName;
}

function typeLabel(metadataType: string): string {
  return METADATA_TYPE_LABELS[metadataType] ?? metadataType;
}
