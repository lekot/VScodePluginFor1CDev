import * as path from 'path';

type PathApi = Pick<typeof path, 'join' | 'sep' | 'isAbsolute'>;

export function appendCanonicalDirectoryEntryPath(
  directoryPath: string,
  entryName: string,
  pathApi: PathApi = path,
): string {
  if (!directoryPath || entryName.length === 0 || entryName === '.' || entryName === '..'
    || pathApi.isAbsolute(entryName) || entryName.includes(pathApi.sep)
    || (pathApi.sep === '\\' && entryName.includes('/'))) {
    throw new TypeError('Directory entry name must be a valid basename.');
  }
  const isCurrentDirectory = directoryPath === '.' || directoryPath === `.${pathApi.sep}`;
  const isCurrentDriveDirectory = pathApi.sep === '\\' && directoryPath.length === 3
    && directoryPath.charCodeAt(1) === 58 && directoryPath.charCodeAt(2) === 46;
  if (isCurrentDirectory || isCurrentDriveDirectory) {return pathApi.join(directoryPath, entryName);}
  return directoryPath.endsWith(pathApi.sep)
    ? `${directoryPath}${entryName}`
    : `${directoryPath}${pathApi.sep}${entryName}`;
}
