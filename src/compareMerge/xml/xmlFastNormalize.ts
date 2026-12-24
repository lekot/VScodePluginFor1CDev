/**
 * Fast equivalent of `value.trim().normalize('NFC').toLocaleLowerCase('en-US')`.
 *
 * Precomposed ASCII (`< 0x80`) and basic Cyrillic (`0x0400..0x045f`, including
 * `А-Я`, `а-я`, `Ё`/`ё`) are already NFC-normalized and match `toLowerCase()`
 * identically to `toLocaleLowerCase('en-US')`. Any string containing code units
 * outside those ranges falls back to the full Unicode NFC + locale path.
 */
export function normalizeXmlNameFast(value: string): string {
  const trimmed = value.trim();
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code >= 0x80 && (code < 0x0400 || code > 0x045f)) {
      return trimmed.normalize('NFC').toLocaleLowerCase('en-US');
    }
  }
  return trimmed.toLowerCase();
}
