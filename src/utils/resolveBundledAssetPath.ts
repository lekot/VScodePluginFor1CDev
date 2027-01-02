import * as fs from 'fs';
import * as path from 'path';

/**
 * Resolves a bundled HTML webview asset across unbundled (`dist/<dir>/<file>`),
 * esbuild-bundled (`dist/extension.js` where `__dirname === <ext>/dist`),
 * extensionPath, and source layouts.
 */
export function resolveBundledHtmlPath(
  baseDir: string,
  extensionPath: string | undefined,
  relativeFromSrc: string,
): string {
  const fileName = path.basename(relativeFromSrc);
  const candidates = [
    path.join(baseDir, fileName),
    path.join(baseDir, relativeFromSrc),
    ...(extensionPath ? [
      path.join(extensionPath, 'dist', relativeFromSrc),
      path.join(extensionPath, 'src', relativeFromSrc),
    ] : []),
    path.resolve(baseDir, '..', '..', 'src', relativeFromSrc),
    path.resolve(baseDir, '..', '..', '..', 'src', relativeFromSrc),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}

/**
 * Resolves a directory under `resources/` across bundled (`dist/extension.js`),
 * unbundled (`dist/<subpath>/...`), and test layouts.
 */
export function resolveBundledResourceDir(baseDir: string, resourceSubpath: string): string {
  const candidates = [
    path.resolve(baseDir, '..', 'resources', resourceSubpath),
    path.resolve(baseDir, '..', '..', 'resources', resourceSubpath),
    path.resolve(baseDir, '..', '..', '..', 'resources', resourceSubpath),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}
