import {
  isValid1cIdentifier,
} from '../utils/xml/designerMetadataXmlHelpers';
import type {
  BusinessProcessDiagnostic,
  BusinessProcessLink,
  BusinessProcessModel,
  BusinessProcessRoutePoint,
  BusinessProcessUnresolvedBranch,
} from './businessProcessTypes';

/** Analyzes a BusinessProcess route graph and returns every unresolved branch or structural anomaly. */
export function analyzeBusinessProcessBranches(
  routePoints: readonly BusinessProcessRoutePoint[],
  links: readonly BusinessProcessLink[],
): BusinessProcessUnresolvedBranch[] {
  const issues: BusinessProcessUnresolvedBranch[] = [];
  const pointsByKey = new Map<string, BusinessProcessRoutePoint>();
  const startPoints: BusinessProcessRoutePoint[] = [];
  const completionPoints: BusinessProcessRoutePoint[] = [];

  for (const pt of routePoints) {
    pointsByKey.set(pt.name.toLocaleLowerCase('ru-RU'), pt);
    if (pt.kind === 'Start') {
      startPoints.push(pt);
    } else if (pt.kind === 'Completion') {
      completionPoints.push(pt);
    }
  }

  if (startPoints.length === 0) {
    issues.push({
      kind: 'missing-start',
      pointName: 'Start',
      message: 'На карте маршрута отсутствует точка старта (Start).',
    });
  }
  if (completionPoints.length === 0) {
    issues.push({
      kind: 'missing-completion',
      pointName: 'Completion',
      message: 'На карте маршрута отсутствует точка завершения (Completion).',
    });
  }

  const outgoing = new Map<string, BusinessProcessLink[]>();
  const adjacency = new Map<string, string[]>();
  for (const link of links) {
    if (link.decorative) {
      continue;
    }
    const fromKey = link.fromItem.toLocaleLowerCase('ru-RU');
    const toKey = link.toItem.toLocaleLowerCase('ru-RU');
    const hasFrom = pointsByKey.has(fromKey);
    const hasTo = pointsByKey.has(toKey);
    if (!hasFrom || !hasTo) {
      issues.push({
        kind: 'dangling-link',
        pointName: hasFrom ? link.toItem : link.fromItem,
        linkName: link.name,
        message: `Линия "${link.name}" ссылается на отсутствующую точку маршрута (${link.fromItem} → ${link.toItem}).`,
      });
      continue;
    }
    const outList = outgoing.get(fromKey) ?? [];
    outList.push(link);
    outgoing.set(fromKey, outList);

    const adj = adjacency.get(fromKey) ?? [];
    adj.push(toKey);
    adjacency.set(fromKey, adj);
  }

  for (const pt of routePoints) {
    const key = pt.name.toLocaleLowerCase('ru-RU');
    const outLinks = outgoing.get(key) ?? [];

    if (pt.kind === 'Condition') {
      const truePort = pt.truePortIndex ?? 3;
      const falsePort = pt.falsePortIndex ?? 1;
      const hasTrue = outLinks.some((l) => l.fromPortIndex === truePort);
      const hasFalse = outLinks.some((l) => l.fromPortIndex === falsePort);
      if (!hasTrue) {
        issues.push({
          kind: 'missing-true-branch',
          pointName: pt.name,
          branchLabel: 'True',
          message: `Условие "${pt.name}": не подключена ветка «Да» (порт ${truePort}).`,
        });
      }
      if (!hasFalse) {
        issues.push({
          kind: 'missing-false-branch',
          pointName: pt.name,
          branchLabel: 'False',
          message: `Условие "${pt.name}": не подключена ветка «Нет» (порт ${falsePort}).`,
        });
      }
      for (const l of outLinks) {
        if (l.fromPortIndex !== truePort && l.fromPortIndex !== falsePort) {
          issues.push({
            kind: 'unmatched-condition-port',
            pointName: pt.name,
            linkName: l.name,
            message: `Условие "${pt.name}": линия "${l.name}" выходит из порта ${l.fromPortIndex}, не совпадающего с True (${truePort}) или False (${falsePort}).`,
          });
        }
      }
    } else if (pt.kind !== 'Completion' && outLinks.length === 0) {
      issues.push({
        kind: 'dead-end-point',
        pointName: pt.name,
        message: `Точка "${pt.name}" (${pt.kind}) не имеет исходящих переходов.`,
      });
    }
  }

  if (startPoints.length > 0) {
    const visited = new Set<string>();
    const queue = startPoints.map((s) => s.name.toLocaleLowerCase('ru-RU'));
    for (const q of queue) {
      visited.add(q);
    }
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const nxt of adjacency.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    for (const pt of routePoints) {
      const key = pt.name.toLocaleLowerCase('ru-RU');
      if (!visited.has(key)) {
        issues.push({
          kind: 'unreachable-point',
          pointName: pt.name,
          message: `Точка "${pt.name}" (${pt.kind}) недостижима из точки старта.`,
        });
      }
    }
  }

  return issues;
}

/** Validates a BusinessProcess model, its route map graph, unresolved branches, and BSL handlers. */
export function validateBusinessProcessModel(
  model: BusinessProcessModel,
  handlerKeys?: ReadonlySet<string>,
): BusinessProcessDiagnostic[] {
  const diagnostics: BusinessProcessDiagnostic[] = [];
  const pointsByKey = new Map<string, BusinessProcessRoutePoint>();
  const linkNames = new Set<string>();
  let startCount = 0;

  for (const pt of model.routePoints) {
    const key = pt.name.toLocaleLowerCase('ru-RU');
    if (!isValid1cIdentifier(pt.name)) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_ROUTE_POINT_NAME',
        message: `Некорректное имя точки маршрута: "${pt.name}".`,
        target: pt.name,
      });
    } else if (pointsByKey.has(key)) {
      diagnostics.push({
        severity: 'error',
        code: 'DUPLICATE_ROUTE_POINT_NAME',
        message: `Дублирующееся имя точки маршрута: "${pt.name}".`,
        target: pt.name,
      });
    } else {
      pointsByKey.set(key, pt);
    }
    if (pt.kind === 'Start') {
      startCount += 1;
    }
  }

  if (model.hasFlowchartFile || model.routePoints.length > 0) {
    if (startCount === 0) {
      diagnostics.push({
        severity: 'error',
        code: 'MISSING_START_POINT',
        message: 'Карта маршрута должна содержать точку Start.',
      });
    } else if (startCount > 1) {
      diagnostics.push({
        severity: 'error',
        code: 'MULTIPLE_START_POINTS',
        message: `На карте маршрута найдено несколько точек Start (${startCount}).`,
      });
    }
  }

  for (const link of model.links) {
    const linkKey = link.name.toLocaleLowerCase('ru-RU');
    if (!link.name.trim()) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_LINK_NAME',
        message: `Линия соединения id=${link.id} не имеет имени.`,
      });
    } else if (linkNames.has(linkKey)) {
      diagnostics.push({
        severity: 'error',
        code: 'DUPLICATE_LINK_NAME',
        message: `Дублирующееся имя линии соединения: "${link.name}".`,
        target: link.name,
      });
    } else {
      linkNames.add(linkKey);
    }

    if (link.decorative) {
      continue;
    }
    const fromPt = pointsByKey.get(link.fromItem.toLocaleLowerCase('ru-RU'));
    const toPt = pointsByKey.get(link.toItem.toLocaleLowerCase('ru-RU'));
    if (!fromPt || !toPt) {
      diagnostics.push({
        severity: 'error',
        code: 'DANGLING_LINK',
        message: `Линия "${link.name}" ссылается на несуществующую точку (${link.fromItem} → ${link.toItem}).`,
        target: link.name,
      });
      continue;
    }
    if (fromPt.name.toLocaleLowerCase('ru-RU') === toPt.name.toLocaleLowerCase('ru-RU')) {
      diagnostics.push({
        severity: 'error',
        code: 'SELF_LOOP_LINK',
        message: `Линия "${link.name}" замыкает точку "${fromPt.name}" саму на себя.`,
        target: link.name,
      });
    }
    if (fromPt.kind === 'Completion') {
      diagnostics.push({
        severity: 'error',
        code: 'OUTGOING_FROM_COMPLETION',
        message: `Линия "${link.name}" не может выходить из точки завершения "${fromPt.name}".`,
        target: link.name,
      });
    }
    if (toPt.kind === 'Start') {
      diagnostics.push({
        severity: 'error',
        code: 'INCOMING_TO_START',
        message: `Линия "${link.name}" не может входить в точку старта "${toPt.name}".`,
        target: link.name,
      });
    }
  }

  if (model.routePoints.some((p) => p.kind === 'Activity') && !model.taskRef.trim()) {
    diagnostics.push({
      severity: 'warning',
      code: 'MISSING_TASK_REFERENCE',
      message: 'На карте маршрута есть точки действия (Activity), но у бизнес-процесса не указана задача (Task).',
      target: model.name,
    });
  }

  const unresolved = analyzeBusinessProcessBranches(model.routePoints, model.links);
  for (const item of unresolved) {
    if (item.kind === 'missing-start' || item.kind === 'dangling-link') {
      continue;
    }
    diagnostics.push({
      severity: 'warning',
      code: mapUnresolvedCode(item.kind),
      message: item.message,
      target: item.linkName ?? item.pointName,
    });
  }

  if (handlerKeys) {
    for (const pt of model.routePoints) {
      for (const ev of pt.events) {
        if (ev.handler && !handlerKeys.has(ev.handler.toLocaleLowerCase('ru-RU'))) {
          diagnostics.push({
            severity: 'warning',
            code: 'MISSING_BSL_HANDLER',
            message: `Точка "${pt.name}", событие "${ev.name}": обработчик "${ev.handler}" не найден в ObjectModule.bsl.`,
            target: ev.handler,
          });
        }
      }
    }
  }

  return diagnostics;
}

function mapUnresolvedCode(kind: BusinessProcessUnresolvedBranch['kind']): string {
  switch (kind) {
    case 'missing-true-branch': return 'CONDITION_UNRESOLVED_TRUE_BRANCH';
    case 'missing-false-branch': return 'CONDITION_UNRESOLVED_FALSE_BRANCH';
    case 'unmatched-condition-port': return 'CONDITION_UNMATCHED_PORT';
    case 'unreachable-point': return 'UNREACHABLE_ROUTE_POINT';
    case 'dead-end-point': return 'DEAD_END_ROUTE_POINT';
    case 'missing-completion': return 'MISSING_COMPLETION_POINT';
    default: return 'UNRESOLVED_BRANCH';
  }
}

/** Builds a plain-text summary of the route map and unresolved branches for clipboard export. */
export function formatBusinessProcessSummary(model: BusinessProcessModel): string {
  const lines: string[] = [
    `BusinessProcess: ${model.name} (${model.format}, ${model.mode})`,
    `Task: ${model.taskRef || '-'}`,
    `Route points (${model.routePoints.length}):`,
  ];
  for (const pt of model.routePoints) {
    lines.push(`  - [${pt.kind}] ${pt.name} (id=${pt.id})`);
  }
  lines.push(`Links (${model.links.length}):`);
  for (const link of model.links) {
    lines.push(`  - ${link.name}: ${link.fromItem}[p${link.fromPortIndex}] -> ${link.toItem}[p${link.toPortIndex}] (${link.branchKind})`);
  }
  if (model.unresolvedBranches.length > 0) {
    lines.push(`Unresolved branches (${model.unresolvedBranches.length}):`);
    for (const u of model.unresolvedBranches) {
      lines.push(`  ! [${u.kind}] ${u.message}`);
    }
  }
  return lines.join('\n');
}
