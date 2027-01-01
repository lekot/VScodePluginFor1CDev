import { validateElementName } from '../utils/elementNameValidator';
import {
  INTEGRATION_CHANNEL_DIRECTIONS,
  type IntegrationServiceDiagnostic,
  type IntegrationServiceModel,
} from './integrationServiceTypes';

const VALID_DIRECTIONS = new Set<string>(INTEGRATION_CHANNEL_DIRECTIONS);

function containsWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      return true;
    }
  }
  return false;
}

function isHttpOrHttpsUrl(value: string): boolean {
  const lower = value.toLocaleLowerCase('en-US');
  return lower.startsWith('https://') || lower.startsWith('http://'); // NOSONAR — scheme prefix check only, no network transport
}

/** Validates an IntegrationService model against 1C platform rules and limits. */
export function validateIntegrationServiceModel(
  model: IntegrationServiceModel,
  knownHandlers?: ReadonlySet<string>,
): IntegrationServiceDiagnostic[] {
  const diagnostics: IntegrationServiceDiagnostic[] = [];

  const addr = model.externalIntegrationServiceAddress.trim();
  if (addr) {
    if (containsWhitespace(addr)) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_SERVICE_ADDRESS_WHITESPACE',
        message: 'Адрес внешнего сервиса интеграции не должен содержать пробелов.',
      });
    } else if (!isHttpOrHttpsUrl(addr)) {
      diagnostics.push({
        severity: 'warning',
        code: 'NON_HTTP_SERVICE_ADDRESS',
        message: `Адрес «${addr}» не начинается с http:// или https://.`, // NOSONAR — diagnostic message text only
      });
    }
  }

  const seenChannelNames = new Set<string>();
  const seenExternalByDir = new Map<string, string>();

  for (const ch of model.channels) {
    const nameErr = validateElementName(ch.name, []);
    if (nameErr) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_CHANNEL_NAME',
        message: `Некорректное имя канала «${ch.name}»: ${nameErr}`,
        channelName: ch.name,
      });
    }
    const nameKey = ch.name.trim().toLocaleLowerCase('ru-RU');
    if (nameKey) {
      if (seenChannelNames.has(nameKey)) {
        diagnostics.push({
          severity: 'error',
          code: 'DUPLICATE_CHANNEL_NAME',
          message: `Дублирующееся имя канала «${ch.name}».`,
          channelName: ch.name,
        });
      }
      seenChannelNames.add(nameKey);
    }

    if (!VALID_DIRECTIONS.has(ch.messageDirection)) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_MESSAGE_DIRECTION',
        message: `Недопустимое направление сообщений «${ch.messageDirection}» у канала «${ch.name}».`,
        channelName: ch.name,
      });
    }

    const extName = ch.externalChannelName.trim();
    if (!extName) {
      diagnostics.push({
        severity: 'warning',
        code: 'EMPTY_EXTERNAL_CHANNEL_NAME',
        message: `Для канала «${ch.name}» не задано имя внешнего канала.`,
        channelName: ch.name,
      });
    } else {
      const extKey = `${ch.messageDirection}:${extName.toLocaleLowerCase('en-US')}`;
      const prevOwner = seenExternalByDir.get(extKey);
      if (prevOwner) {
        diagnostics.push({
          severity: 'warning',
          code: 'DUPLICATE_EXTERNAL_CHANNEL_NAME',
          message: `Внешний канал «${extName}» (${ch.messageDirection}) совпадает с каналом «${prevOwner}».`,
          channelName: ch.name,
        });
      } else {
        seenExternalByDir.set(extKey, ch.name);
      }
    }

    const handler = ch.receiveMessageProcessing.trim();
    if (ch.messageDirection === 'Send') {
      if (handler) {
        diagnostics.push({
          severity: 'error',
          code: 'SEND_CHANNEL_WITH_HANDLER',
          message: `Платформа 1С запрещает задавать обработчик получения сообщения для исходящего канала (Send) «${ch.name}».`,
          channelName: ch.name,
        });
      }
      continue;
    }

    if (!handler) {
      diagnostics.push({
        severity: 'warning',
        code: 'EMPTY_RECEIVE_HANDLER',
        message: `Для входящего канала (Receive) «${ch.name}» не указан обработчик ReceiveMessageProcessing.`,
        channelName: ch.name,
      });
    } else if (validateElementName(handler, []) !== null) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_RECEIVE_HANDLER_NAME',
        message: `Некорректное имя обработчика «${handler}» у канала «${ch.name}».`,
        channelName: ch.name,
      });
    } else if (knownHandlers && !knownHandlers.has(handler.toLocaleLowerCase('ru-RU'))) {
      diagnostics.push({
        severity: 'warning',
        code: 'MISSING_BSL_HANDLER',
        message: `Обработчик «${handler}» не найден в Module.bsl.`,
        channelName: ch.name,
      });
    }
  }

  return diagnostics;
}

/** Formats an IntegrationService contract as a concise copyable Markdown summary table. */
export function formatIntegrationServiceSummary(model: IntegrationServiceModel): string {
  const lines = [
    `# Сервис интеграции: ${model.name}`,
    '',
    `- Адрес: \`${model.externalIntegrationServiceAddress || '—'}\``,
    '',
    '| Канал | Направление | Внешний канал | Транзакционный | Обработчик |',
    '|---|---|---|---|---|',
  ];
  for (const ch of model.channels) {
    lines.push(
      `| ${ch.name} | ${ch.messageDirection} | \`${ch.externalChannelName || '—'}\` | ${ch.transactioned ? 'Да' : 'Нет'} | \`${ch.receiveMessageProcessing || '—'}\` |`,
    );
  }
  return lines.join('\n');
}
