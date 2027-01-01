import * as fs from 'fs';
import * as path from 'path';
import { elementChildren, parseXmlDocument, textContent, type XmlElement } from '../compareMerge/xml/xmlDom';
import { findChild, getChildText } from '../utils/xml/designerMetadataXmlHelpers';
import type {
  TaskAddressingRegisterContext,
  TaskAddressingRegisterDimensionContext,
  TaskAddressingWorkspaceContext,
  TaskSessionParameterContext,
} from './taskTypes';

const MAX_SCANNED_FILES = 500;

export function emptyTaskWorkspaceContext(): TaskAddressingWorkspaceContext {
  return {
    hasRegistersDir: false,
    hasSessionParametersDir: false,
    registers: [],
    sessionParameters: [],
  };
}

/** Resolves the configuration root directory for a Task Designer XML or EDT `.mdo` file. */
export function resolveTaskConfigRoot(taskFilePath: string): string {
  if (taskFilePath.toLocaleLowerCase('en-US').endsWith('.mdo')) {
    return path.dirname(path.dirname(path.dirname(taskFilePath)));
  }
  return path.dirname(path.dirname(taskFilePath));
}

/** Extracts `<v8:Type>` and `<v8:TypeSet>` values from a Designer `<Type>` element. */
export function extractDesignerRawTypes(typeEl: XmlElement | undefined): {
  readonly rawTypes: string[];
  readonly hasTypeSet: boolean;
  readonly hasQualifiers: boolean;
} {
  if (!typeEl) {
    return { rawTypes: [], hasTypeSet: false, hasQualifiers: false };
  }
  const children = elementChildren(typeEl);
  const types = children.filter((el) => el.localName === 'Type').map((el) => textContent(el).trim()).filter(Boolean);
  const typeSets = children.filter((el) => el.localName === 'TypeSet').map((el) => textContent(el).trim()).filter(Boolean);
  const hasQualifiers = children.some((el) => el.localName.endsWith('Qualifiers'));
  return {
    rawTypes: [...types, ...typeSets],
    hasTypeSet: typeSets.length > 0,
    hasQualifiers,
  };
}

/** Scans sibling `InformationRegisters/*.xml` and `SessionParameters/*.xml` for platform addressing validation. */
export function inspectTaskAddressingWorkspaceContext(taskFilePath: string): TaskAddressingWorkspaceContext {
  const configRoot = resolveTaskConfigRoot(taskFilePath);
  const registersDir = path.join(configRoot, 'InformationRegisters');
  const sessionParamsDir = path.join(configRoot, 'SessionParameters');
  const hasRegistersDir = fs.existsSync(registersDir);
  const hasSessionParametersDir = fs.existsSync(sessionParamsDir);

  const registers: TaskAddressingRegisterContext[] = [];
  if (hasRegistersDir) {
    const files = listXmlFilesSafe(registersDir);
    for (const fp of files) {
      const reg = parseRegisterSummary(fp);
      if (reg) {
        registers.push(reg);
      }
    }
    registers.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  const sessionParameters: TaskSessionParameterContext[] = [];
  if (hasSessionParametersDir) {
    const files = listXmlFilesSafe(sessionParamsDir);
    for (const fp of files) {
      const sp = parseSessionParamSummary(fp);
      if (sp) {
        sessionParameters.push(sp);
      }
    }
    sessionParameters.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  return { hasRegistersDir, hasSessionParametersDir, registers, sessionParameters };
}

function listXmlFilesSafe(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLocaleLowerCase('en-US').endsWith('.xml'))
      .slice(0, MAX_SCANNED_FILES)
      .map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
}

function parseRegisterSummary(filePath: string): TaskAddressingRegisterContext | undefined {
  try {
    const xml = fs.readFileSync(filePath, 'utf8');
    const doc = parseXmlDocument(xml);
    const regEl = doc.root.localName === 'MetaDataObject'
      ? findChild(doc.root, 'InformationRegister')
      : doc.root;
    if (!regEl || regEl.localName !== 'InformationRegister') {
      return undefined;
    }
    const name = getChildText(findChild(regEl, 'Properties'), 'Name');
    if (!name) {
      return undefined;
    }
    const childObjects = findChild(regEl, 'ChildObjects');
    const dimensions: TaskAddressingRegisterDimensionContext[] = childObjects
      ? elementChildren(childObjects)
        .filter((el) => el.localName === 'Dimension')
        .map((dimEl) => {
          const props = findChild(dimEl, 'Properties');
          const dimName = getChildText(props, 'Name');
          return {
            name: dimName,
            ref: `InformationRegister.${name}.Dimension.${dimName}`,
            rawTypes: extractDesignerRawTypes(findChild(props, 'Type')).rawTypes,
          };
        })
        .filter((d) => d.name.length > 0)
      : [];
    return {
      name,
      ref: `InformationRegister.${name}`,
      dimensions,
    };
  } catch {
    return undefined;
  }
}

function parseSessionParamSummary(filePath: string): TaskSessionParameterContext | undefined {
  try {
    const xml = fs.readFileSync(filePath, 'utf8');
    const doc = parseXmlDocument(xml);
    const spEl = doc.root.localName === 'MetaDataObject'
      ? findChild(doc.root, 'SessionParameter')
      : doc.root;
    if (!spEl || spEl.localName !== 'SessionParameter') {
      return undefined;
    }
    const props = findChild(spEl, 'Properties');
    const name = getChildText(props, 'Name');
    if (!name) {
      return undefined;
    }
    return {
      name,
      ref: `SessionParameter.${name}`,
      rawTypes: extractDesignerRawTypes(findChild(props, 'Type')).rawTypes,
    };
  } catch {
    return undefined;
  }
}
