import * as fs from 'fs';
import { XMLParser, XMLBuilder } from 'fast-xml-parser';
import { Logger } from '../utils/logger';

/**
 * XML parsing options for fast-xml-parser
 */
const XML_PARSER_OPTIONS = {
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseTagValue: false,
  trimValues: true,
  cdataTagName: '__cdata',
  cdataPositionChar: '\\\\',
  parseTrueNumberOnly: false,
  numParseOptions: {
    hex: false,
    leadingZeros: false,
    skipLike: /^$/,
  },
  arrayMode: false,
  attrNodeName: '@_',
  ignoreNameSpace: false,
  removeNSPrefix: false,
};

const XML_PRESERVING_TEXT_PARSER_OPTIONS = {
  ...XML_PARSER_OPTIONS,
  trimValues: false,
};

/** Segments that must not be used in dot-path navigation (prototype pollution). */
const UNSAFE_XML_PATH_SEGMENT = new Set(['__proto__', 'constructor', 'prototype']);

function assertSafeXmlPathSegments(parts: readonly string[]): void {
  for (const p of parts) {
    if (UNSAFE_XML_PATH_SEGMENT.has(p)) {
      throw new Error(`Invalid path segment: ${p}`);
    }
  }
}

/**
 * XML Parser for 1C metadata files
 */
export class XmlParser {
  private static parser = new XMLParser(XML_PARSER_OPTIONS);
  private static preservingTextParser = new XMLParser(XML_PRESERVING_TEXT_PARSER_OPTIONS);
  private static builder = new XMLBuilder(XML_PARSER_OPTIONS);

  /**
   * Parse XML file synchronously (can block on large files).
   * @deprecated Use parseFileAsync() instead to avoid blocking the event loop
   * @param filePath Path to XML file
   * @returns Parsed XML object
   */
  static parseFile(filePath: string): Record<string, unknown> {
      try {
        if (!fs.existsSync(filePath)) {
          throw new Error(`File not found: ${filePath}`);
        }
        const xmlContent = fs.readFileSync(filePath, 'utf-8');
        return this.parseString(xmlContent);
      } catch (error) {
        Logger.error(`Error parsing XML file: ${filePath}`, error);
        throw new Error(`Failed to parse XML file: ${filePath}. ${error instanceof Error ? error.message : String(error)}`);
      }
    }


  /**
   * Parse XML file asynchronously (non-blocking).
   * @param filePath Path to XML file
   * @returns Parsed XML object
   */
  static async parseFileAsync(filePath: string): Promise<Record<string, unknown>> {
    let xmlContent: string;
    try {
      xmlContent = await fs.promises.readFile(filePath, 'utf-8');
    } catch (err: unknown) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code === 'ENOENT') {
        const notFound = new Error(`File not found: ${filePath}`) as Error & { code?: string };
        notFound.code = 'ENOENT';
        throw notFound;
      }
      throw err;
    }
    return this.parseString(xmlContent);
  }

  /**
   * Parse XML string and return parsed object
   * @param xmlString XML content as string
   * @returns Parsed XML object
   */
  static parseString(xmlString: string): Record<string, unknown> {
    return this.parseWithParser(xmlString, this.parser);
  }

  /** Parses XML while preserving text-node whitespace for selective root projections. */
  static parseStringPreservingText(xmlString: string): Record<string, unknown> {
    return this.parseWithParser(xmlString, this.preservingTextParser);
  }

  private static parseWithParser(xmlString: string, parser: XMLParser): Record<string, unknown> {
    if (typeof xmlString !== 'string' || xmlString.trim() === '') {
      throw new Error('Invalid XML: empty or not a string');
    }
    try {
      const parsed = parser.parse(xmlString);
      return parsed as Record<string, unknown>;
    } catch (error) {
      Logger.error('Error parsing XML string', error);
      throw new Error(`Failed to parse XML: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Convert object to XML string
   * @param obj Object to convert
   * @returns XML string
   */
  static objectToXml(obj: Record<string, unknown>): string {
    try {
      const body = this.builder.build(obj) as string;
      if (!body) {
        return '';
      }
      // builder already emits <?xml...?> when the parsed object contains a `?xml` key
      // (which fast-xml-parser preserves from the source file). Avoid duplicating it.
      const hasDeclaration = body.trimStart().startsWith('<?xml');
      return hasDeclaration ? body : `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
    } catch (error) {
      Logger.error('Error converting object to XML', error);
      throw new Error(`Failed to convert object to XML: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Get root element name from XML file (synchronous - blocks event loop)
   * @deprecated Use getRootElementNameAsync() instead to avoid blocking the event loop
   * @param filePath Path to XML file
   * @returns Root element name
   */
  static getRootElementName(filePath: string): string {
    try {
      const parsed = this.parseFile(filePath);
      const keys = Object.keys(parsed);
      return keys[0] || 'Unknown';
    } catch (error) {
      Logger.error(`Error getting root element name from ${filePath}`, error);
      throw error;
    }
  }

  /**
   * Get root element name from XML file asynchronously (non-blocking)
   * @param filePath Path to XML file
   * @returns Root element name
   */
  static async getRootElementNameAsync(filePath: string): Promise<string> {
    try {
      const parsed = await this.parseFileAsync(filePath);
      const keys = Object.keys(parsed);
      return keys[0] || 'Unknown';
    } catch (error) {
      Logger.error(`Error getting root element name from ${filePath}`, error);
      throw error;
    }
  }

  /**
   * Get element by path from parsed XML
   * @param obj Parsed XML object
   * @param path Path to element (e.g., 'Configuration.Properties.Name')
   * @returns Element value or undefined
   */
  static getElementByPath(obj: Record<string, unknown>, elementPath: string): unknown {
    const parts = elementPath.split('.');
    assertSafeXmlPathSegments(parts);
    let current: unknown = obj;

    for (const part of parts) {
      if (current && typeof current === 'object') {
        const descriptor = Object.getOwnPropertyDescriptor(current, part);
        if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
          return undefined;
        }
        current = descriptor.value;
      } else {
        return undefined;
      }
    }

    return current;
  }

  /**
   * Set element by path in parsed XML
   * @param obj Parsed XML object
   * @param elementPath Path to element
   * @param value Value to set
   */
  static setElementByPath(obj: Record<string, unknown>, elementPath: string, value: unknown): void {
    const parts = elementPath.split('.');
    assertSafeXmlPathSegments(parts);
    let current: object = obj;

    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      const descriptor = Object.getOwnPropertyDescriptor(current, part);
      if (!descriptor) {
        const child: Record<string, unknown> = {};
        Object.defineProperty(current, part, {
          value: child,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        current = child;
        continue;
      }

      if (!Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
        throw new Error(`Cannot traverse accessor path segment: ${part}`);
      }

      const next = descriptor.value;
      if (next === null || typeof next !== 'object') {
        throw new Error(`Invalid primitive intermediate path segment: ${part}`);
      }
      current = next;
    }

    const leaf = parts[parts.length - 1];
    const descriptor = Object.getOwnPropertyDescriptor(current, leaf);
    if (descriptor && !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
      throw new Error(`Cannot assign accessor path segment: ${leaf}`);
    }
    Object.defineProperty(current, leaf, descriptor
      ? { ...descriptor, value }
      : { value, enumerable: true, writable: true, configurable: true });
  }

  /**
   * Validate XML structure (synchronous - blocks event loop)
   * @deprecated Use isValidXmlAsync() instead to avoid blocking the event loop
   * @param filePath Path to XML file
   * @returns true if valid XML
   */
  static isValidXml(filePath: string): boolean {
    try {
      this.parseFile(filePath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Validate XML structure asynchronously (non-blocking)
   * @param filePath Path to XML file
   * @returns true if valid XML
   */
  static async isValidXmlAsync(filePath: string): Promise<boolean> {
    try {
      await this.parseFileAsync(filePath);
      return true;
    } catch {
      return false;
    }
  }
}
