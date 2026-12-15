import * as path from 'path';

/**
 * Creates a relative-path projector for manifest collectors.
 * Targets must already be lexically normalized by the collector that supplies them.
 * This internal helper is not a general replacement for path.relative.
 * Relative roots always use path.relative for every target.
 * @internal
 */
export function createManifestRelativePathProjector(
  normalizedRootPath: string,
  pathApi: Pick<typeof path, 'isAbsolute' | 'relative' | 'sep'> = path,
): (normalizedTargetPath: string) => string {
  if (!pathApi.isAbsolute(normalizedRootPath)) {
    return (normalizedTargetPath) => pathApi.relative(normalizedRootPath, normalizedTargetPath);
  }

  const rootPrefix = normalizedRootPath.endsWith(pathApi.sep)
    ? normalizedRootPath
    : `${normalizedRootPath}${pathApi.sep}`;

  return (normalizedTargetPath) => {
    if (normalizedTargetPath.length > rootPrefix.length
      && pathApi.isAbsolute(normalizedTargetPath)
      && !normalizedTargetPath.endsWith(pathApi.sep)
      && normalizedTargetPath.startsWith(rootPrefix)) {
      return normalizedTargetPath.slice(rootPrefix.length);
    }
    return pathApi.relative(normalizedRootPath, normalizedTargetPath);
  };
}
