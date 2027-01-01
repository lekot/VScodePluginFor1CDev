import * as fs from 'fs';
import * as path from 'path';
import { parseXmlDocument } from '../compareMerge/xml/xmlDom';
import { findChild, getChildText } from '../utils/xml/designerMetadataXmlHelpers';
import type { LocalizationLanguageInfo, LocalizationWorkspaceContext } from './localizationTypes';

export function emptyLocalizationWorkspaceContext(): LocalizationWorkspaceContext {
  return { languages: [] };
}

/** Resolves configuration root from `Configuration.xml`, Designer XML object/Ext paths, or EDT `.mdo` paths. */
export function resolveLocalizationConfigRoot(filePath: string): string {
  const normalized = path.resolve(filePath);
  const baseName = path.basename(normalized).toLocaleLowerCase('en-US');
  if (baseName === 'configuration.xml') {
    return path.dirname(normalized);
  }
  const parts = normalized.split(path.sep);
  const srcIdx = parts.lastIndexOf('src');
  if (srcIdx >= 0 && normalized.toLocaleLowerCase('en-US').endsWith('.mdo')) {
    return parts.slice(0, srcIdx).join(path.sep) || path.dirname(normalized);
  }
  const extIdx = parts.lastIndexOf('Ext');
  if (extIdx >= 2) {
    return parts.slice(0, extIdx - 2).join(path.sep) || path.dirname(normalized);
  }
  const parent = path.dirname(normalized);
  const grandParent = path.dirname(parent);
  if (fs.existsSync(path.join(grandParent, 'Configuration.xml'))) {
    return grandParent;
  }
  if (fs.existsSync(path.join(parent, 'Configuration.xml'))) {
    return parent;
  }
  return grandParent;
}

function stripLanguageRef(raw: string): string {
  const trimmed = raw.trim();
  const idx = trimmed.indexOf('.');
  return idx >= 0 && trimmed.slice(0, idx) === 'Language' ? trimmed.slice(idx + 1) : trimmed;
}

function scanDesignerLanguagesDir(langsDir: string, defaultLanguageName?: string): LocalizationLanguageInfo[] {
  const languages: LocalizationLanguageInfo[] = [];
  if (!fs.existsSync(langsDir)) {
    return languages;
  }
  for (const entry of fs.readdirSync(langsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.toLocaleLowerCase('en-US').endsWith('.xml')) {
      continue;
    }
    const langFile = path.join(langsDir, entry.name);
    try {
      const doc = parseXmlDocument(fs.readFileSync(langFile, 'utf8'));
      const langEl = doc.root.localName === 'MetaDataObject' ? findChild(doc.root, 'Language') : doc.root;
      const props = findChild(langEl, 'Properties');
      const name = getChildText(props, 'Name') || path.basename(entry.name, '.xml');
      const languageCode = getChildText(props, 'LanguageCode');
      languages.push({
        name,
        languageCode,
        isDefault: Boolean(defaultLanguageName && name === defaultLanguageName),
        filePath: langFile,
      });
    } catch {
      // Ignore malformed sibling Language XML; editor still opens the target object.
    }
  }
  languages.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name, 'ru'));
  return languages;
}

function readDesignerLanguages(configRoot: string): LocalizationWorkspaceContext | undefined {
  const cfgPath = path.join(configRoot, 'Configuration.xml');
  if (!fs.existsSync(cfgPath)) {
    return undefined;
  }
  let defaultLanguageName: string | undefined;
  try {
    const doc = parseXmlDocument(fs.readFileSync(cfgPath, 'utf8'));
    const cfgEl = doc.root.localName === 'MetaDataObject' ? findChild(doc.root, 'Configuration') : doc.root;
    const rawDefault = getChildText(findChild(cfgEl, 'Properties'), 'DefaultLanguage');
    if (rawDefault) {
      defaultLanguageName = stripLanguageRef(rawDefault);
    }
  } catch {
    defaultLanguageName = undefined;
  }

  const languages = scanDesignerLanguagesDir(path.join(configRoot, 'Languages'), defaultLanguageName);
  const defaultInfo = languages.find((l) => l.isDefault);
  return {
    configRoot,
    defaultLanguageName,
    defaultLanguageCode: defaultInfo?.languageCode || undefined,
    languages,
  };
}

function readEdtLanguages(configRoot: string): LocalizationWorkspaceContext | undefined {
  const cfgPath = path.join(configRoot, 'src', 'Configuration', 'Configuration.mdo');
  if (!fs.existsSync(cfgPath)) {
    return undefined;
  }
  let defaultLanguageName: string | undefined;
  try {
    const doc = parseXmlDocument(fs.readFileSync(cfgPath, 'utf8'));
    const rawDefault = getChildText(doc.root, 'defaultLanguage');
    if (rawDefault) {
      defaultLanguageName = stripLanguageRef(rawDefault);
    }
  } catch {
    defaultLanguageName = undefined;
  }

  const langsDir = path.join(configRoot, 'src', 'Languages');
  const languages: LocalizationLanguageInfo[] = [];
  if (fs.existsSync(langsDir)) {
    for (const entry of fs.readdirSync(langsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const mdoPath = path.join(langsDir, entry.name, `${entry.name}.mdo`);
      if (!fs.existsSync(mdoPath)) {
        continue;
      }
      try {
        const doc = parseXmlDocument(fs.readFileSync(mdoPath, 'utf8'));
        const name = getChildText(doc.root, 'name') || entry.name;
        const languageCode = getChildText(doc.root, 'languageCode');
        languages.push({
          name,
          languageCode,
          isDefault: Boolean(defaultLanguageName && name === defaultLanguageName),
          filePath: mdoPath,
        });
      } catch {
        // Ignore malformed sibling Language.mdo.
      }
    }
  }
  languages.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name, 'ru'));
  const defaultInfo = languages.find((l) => l.isDefault);
  return {
    configRoot,
    defaultLanguageName,
    defaultLanguageCode: defaultInfo?.languageCode || undefined,
    languages,
  };
}

/** Collects configured languages and default language metadata for a configuration object path. */
export function inspectLocalizationWorkspaceContext(filePath: string): LocalizationWorkspaceContext {
  const configRoot = resolveLocalizationConfigRoot(filePath);
  const designer = readDesignerLanguages(configRoot);
  if (designer) {
    return designer;
  }
  const edt = readEdtLanguages(configRoot);
  if (edt) {
    return edt;
  }
  const fallbackLanguages = scanDesignerLanguagesDir(path.join(configRoot, 'Languages'));
  if (fallbackLanguages.length > 0) {
    return { configRoot, languages: fallbackLanguages };
  }
  return { configRoot, languages: [] };
}
