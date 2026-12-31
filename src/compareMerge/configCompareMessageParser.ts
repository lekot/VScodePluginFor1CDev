import type { ConfigCompareWebviewToHostMessage } from './configCompareMessages';
import type { CompareJoinStrategy } from './configurationCompareWorkspace';

export function parseWebviewMessage(message: unknown): ConfigCompareWebviewToHostMessage | undefined {
  if (!isRecord(message) || typeof message.type !== 'string') {
    return undefined;
  }

  switch (message.type) {
    case 'ready':
    case 'cancel':
    case 'retry':
    case 'close':
    case 'refresh':
      return hasOnlyKeys(message, ['type']) ? { type: message.type } : undefined;
    case 'setStrategy':
      return hasOnlyKeys(message, ['type', 'strategy']) && isCompareJoinStrategy(message.strategy)
        ? { type: 'setStrategy', strategy: message.strategy }
        : undefined;
    case 'addCustomPair':
      return hasOnlyAllowedKeys(message, ['type', 'leftQualifiedName', 'rightQualifiedName']) &&
        (message.leftQualifiedName === undefined || typeof message.leftQualifiedName === 'string') &&
        (message.rightQualifiedName === undefined || typeof message.rightQualifiedName === 'string')
        ? {
            type: 'addCustomPair',
            leftQualifiedName: message.leftQualifiedName,
            rightQualifiedName: message.rightQualifiedName,
          }
        : undefined;
    case 'removeCustomPair':
      return hasOnlyKeys(message, ['type', 'leftQualifiedName', 'rightQualifiedName']) &&
        typeof message.leftQualifiedName === 'string' && message.leftQualifiedName.length > 0 &&
        typeof message.rightQualifiedName === 'string' && message.rightQualifiedName.length > 0
        ? {
            type: 'removeCustomPair',
            leftQualifiedName: message.leftQualifiedName,
            rightQualifiedName: message.rightQualifiedName,
          }
        : undefined;
    case 'openBslModuleDiff':
    case 'openVisualDiff':
      return hasOnlyKeys(message, ['type', 'nodeId']) && typeof message.nodeId === 'string' && message.nodeId.length > 0
        ? { type: message.type, nodeId: message.nodeId }
        : undefined;
    case 'selectionChanged':
    case 'createPreview':
      return hasOnlyKeys(message, ['type', 'nodeIds']) && isStringArray(message.nodeIds)
        ? { type: message.type, nodeIds: message.nodeIds }
        : undefined;
    case 'approvePreview':
      return hasOnlyKeys(message, ['type', 'previewId']) && typeof message.previewId === 'string'
        ? { type: message.type, previewId: message.previewId }
        : undefined;
    case 'executeMerge':
      return isExecuteMergeMessage(message)
        ? {
            type: 'executeMerge',
            previewId: message.previewId,
            destructiveConfirmed: message.destructiveConfirmed,
          }
        : undefined;
    default:
      return undefined;
  }
}

function isExecuteMergeMessage(
  message: Record<string, unknown>
): message is { type: 'executeMerge'; previewId: string; destructiveConfirmed?: boolean } {
  return (
    hasOnlyAllowedKeys(message, ['type', 'previewId', 'destructiveConfirmed']) &&
    message.type === 'executeMerge' &&
    typeof message.previewId === 'string' &&
    (message.destructiveConfirmed === undefined || typeof message.destructiveConfirmed === 'boolean')
  );
}

function isCompareJoinStrategy(value: unknown): value is CompareJoinStrategy {
  return value === 'left' || value === 'right' || value === 'full';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const expected = new Set(keys);
  return Object.keys(value).every((key) => expected.has(key)) && Object.keys(value).length === keys.length;
}

function hasOnlyAllowedKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const expected = new Set(keys);
  return Object.keys(value).every((key) => expected.has(key));
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
