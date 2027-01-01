import type { LocalizationDiagnostic, LocalizationModel } from './localizationTypes';

const LANG_CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const LANGUAGE_OBJ_CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{1,31}$/;

/** Validates a Localization model (language codes, duplicates, missing translations, and unknown languages). */
export function validateLocalizationModel(model: LocalizationModel): LocalizationDiagnostic[] {
  const diags: LocalizationDiagnostic[] = [];
  const configuredCodes = model.workspaceContext.languages
    .map((l) => l.languageCode.trim())
    .filter((c) => c.length > 0);
  const configuredLowerSet = new Set(configuredCodes.map((c) => c.toLocaleLowerCase('en-US')));

  if (model.objectTag === 'Language') {
    const code = (model.languageCode ?? '').trim();
    if (!code || !LANGUAGE_OBJ_CODE_PATTERN.test(code)) {
      diags.push({
        severity: 'error',
        code: 'INVALID_LANGUAGE_CODE',
        message: `Некорректный код языка "${code}". Ожидается шаблон вида ru, en, en_US.`,
        lang: code || undefined,
      });
    } else {
      const duplicate = model.workspaceContext.languages.find(
        (l) => l.name !== model.name && l.languageCode.trim().toLocaleLowerCase('en-US') === code.toLocaleLowerCase('en-US'),
      );
      if (duplicate) {
        diags.push({
          severity: 'warning',
          code: 'DUPLICATE_WORKSPACE_LANGUAGE_CODE',
          message: `Код языка "${code}" уже используется объектом Language.${duplicate.name}.`,
          lang: code,
        });
      }
    }
  }

  for (const entry of model.entries) {
    const seen = new Set<string>();
    let hasNonEmptyValue = false;
    const filledLowerSet = new Set<string>();

    for (const v of entry.values) {
      const lang = v.lang.trim();
      if (!lang || !LANG_CODE_PATTERN.test(lang)) {
        diags.push({
          severity: 'error',
          code: 'INVALID_LANG_CODE',
          message: `[${entry.key}] Некорректный код языка "${v.lang}".`,
          entryKey: entry.key,
          lang: v.lang,
        });
        continue;
      }
      const lower = lang.toLocaleLowerCase('en-US');
      if (seen.has(lower)) {
        diags.push({
          severity: 'error',
          code: 'DUPLICATE_LANG_CODE',
          message: `[${entry.key}] Дублируется код языка "${lang}".`,
          entryKey: entry.key,
          lang,
        });
      }
      seen.add(lower);

      if (v.content.trim().length > 0) {
        hasNonEmptyValue = true;
        filledLowerSet.add(lower);
      }
      if (configuredLowerSet.size > 0 && !configuredLowerSet.has(lower)) {
        diags.push({
          severity: 'warning',
          code: 'UNKNOWN_LANGUAGE',
          message: `[${entry.key}] Неизвестный язык "${lang}" отсутствует в Languages/*.xml и будет сохранён без потерь.`,
          entryKey: entry.key,
          lang,
        });
      }
    }

    if (hasNonEmptyValue && configuredCodes.length > 1) {
      for (const cfgCode of configuredCodes) {
        if (!filledLowerSet.has(cfgCode.toLocaleLowerCase('en-US'))) {
          diags.push({
            severity: 'warning',
            code: 'MISSING_TRANSLATION',
            message: `[${entry.key}] Отсутствует перевод для языка конфигурации "${cfgCode}".`,
            entryKey: entry.key,
            lang: cfgCode,
          });
        }
      }
    }
  }

  return diags;
}

/** Formats a concise plain-text table of multilingual entries for clipboard export. */
export function formatLocalizationSummary(model: LocalizationModel): string {
  const langs: string[] = [];
  const seen = new Set<string>();
  const addLang = (code: string) => {
    const trimmed = code.trim();
    const key = trimmed.toLocaleLowerCase('en-US');
    if (trimmed && !seen.has(key)) {
      seen.add(key);
      langs.push(trimmed);
    }
  };
  for (const l of model.workspaceContext.languages) {
    addLang(l.languageCode);
  }
  for (const entry of model.entries) {
    for (const v of entry.values) {
      addLang(v.lang);
    }
  }

  const lines: string[] = [
    `${model.objectTag}.${model.name}`,
    ['Ключ', ...langs].join('\t'),
  ];
  for (const entry of model.entries) {
    if (entry.values.length === 0) {
      continue;
    }
    const byLower = new Map(entry.values.map((v) => [v.lang.trim().toLocaleLowerCase('en-US'), v.content]));
    lines.push([entry.key, ...langs.map((l) => byLower.get(l.toLocaleLowerCase('en-US')) ?? '')].join('\t'));
  }
  return lines.join('\n');
}
