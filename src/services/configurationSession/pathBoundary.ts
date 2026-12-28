import * as fs from 'fs';
import * as path from 'path';

export type PathBoundaryErrorCode =
  | 'PATH_REQUIRED'
  | 'PATH_ABSOLUTE'
  | 'PATH_TRAVERSAL'
  | 'PATH_OUTSIDE_ROOT'
  | 'PATH_UNAVAILABLE';

export class PathBoundaryError extends Error {
  constructor(
    readonly code: PathBoundaryErrorCode,
    message: string,
    readonly targetPath?: string,
  ) {
    super(message);
    this.name = 'PathBoundaryError';
  }
}

/** Validates and normalizes a workspace-relative path without touching the filesystem. */
export function validateWorkspaceRelativePath(relativePath: string): string {
  const value = relativePath.trim();
  if (!value) {
    throw new PathBoundaryError('PATH_REQUIRED', 'Относительный путь не задан.');
  }
  if (
    value.includes('\0')
    || path.isAbsolute(value)
    || path.posix.isAbsolute(value)
    || path.win32.isAbsolute(value)
    || /^[a-zA-Z]:/.test(value)
  ) {
    throw new PathBoundaryError('PATH_ABSOLUTE', 'Абсолютный путь в привязке запрещён.', value);
  }

  const segments = value.replace(/\\/g, '/').split('/');
  if (segments.some((segment) => segment === '..')) {
    throw new PathBoundaryError('PATH_TRAVERSAL', 'Путь с переходом в родительский каталог запрещён.', value);
  }

  const normalized = segments.filter((segment) => segment.length > 0 && segment !== '.').join('/');
  if (!normalized) {
    throw new PathBoundaryError('PATH_REQUIRED', 'Относительный путь не задан.', value);
  }
  return normalized;
}

/** Resolves an existing or not-yet-created target and proves its canonical parent stays in root. */
export async function assertPathWithinRoot(
  rootPath: string,
  targetPath: string,
  knownCanonicalRoot?: string,
): Promise<{ canonicalRoot: string; canonicalTarget: string }> {
  const absoluteRoot = path.resolve(rootPath);
  const absoluteTarget = path.resolve(targetPath);
  assertLexicallyInside(absoluteRoot, absoluteTarget);

  let canonicalRoot: string;
  if (knownCanonicalRoot !== undefined) {
    canonicalRoot = knownCanonicalRoot;
  } else {
    try {
      canonicalRoot = await fs.promises.realpath(absoluteRoot);
    } catch (error) {
      throw new PathBoundaryError(
        'PATH_UNAVAILABLE',
        `Не удалось канонизировать корень конфигурации: ${errorMessage(error)}`,
        rootPath,
      );
    }
  }

  const canonicalTarget = await canonicalizePathWithMissingSuffix(absoluteTarget);
  if (!isPathInside(canonicalRoot, canonicalTarget)) {
    throw new PathBoundaryError(
      'PATH_OUTSIDE_ROOT',
      `Путь выходит за границы конфигурации: ${targetPath}`,
      targetPath,
    );
  }
  return { canonicalRoot, canonicalTarget };
}

/**
 * Rechecks that every existing segment from the canonical root to the target parent
 * is a real directory. Call immediately before a namespace-changing operation.
 */
export async function assertNoSymlinkSegments(
  canonicalRoot: string,
  canonicalTarget: string,
): Promise<void> {
  if (!isPathInside(canonicalRoot, canonicalTarget)) {
    throw new PathBoundaryError('PATH_OUTSIDE_ROOT', `Path is outside configuration root: ${canonicalTarget}`);
  }
  const relativeParent = path.relative(canonicalRoot, path.dirname(canonicalTarget));
  let cursor = canonicalRoot;
  const segments = relativeParent === '' ? [] : relativeParent.split(path.sep);
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(cursor);
    } catch (error) {
      if (isMissingError(error)) {
        // Once a parent is absent, no deeper segment can exist yet. mkdir will
        // create the remaining lexical path under the last verified directory.
        break;
      }
      throw new PathBoundaryError(
        'PATH_UNAVAILABLE',
        `Unable to verify target parent ${cursor}: ${errorMessage(error)}`,
        canonicalTarget,
      );
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new PathBoundaryError(
        'PATH_OUTSIDE_ROOT',
        `Target path contains a non-directory or symbolic-link segment: ${cursor}`,
        canonicalTarget,
      );
    }
  }
}

/** Synchronous guard for legacy synchronous deploy path resolution. */
export function assertExistingPathWithinRootSync(
  rootPath: string,
  targetPath: string,
): { canonicalRoot: string; canonicalTarget: string } {
  const absoluteRoot = path.resolve(rootPath);
  const absoluteTarget = path.resolve(targetPath);
  assertLexicallyInside(absoluteRoot, absoluteTarget);
  try {
    const canonicalRoot = fs.realpathSync(absoluteRoot);
    const canonicalTarget = fs.realpathSync(absoluteTarget);
    if (!isPathInside(canonicalRoot, canonicalTarget)) {
      throw new PathBoundaryError(
        'PATH_OUTSIDE_ROOT',
        `Путь выходит за границы workspace: ${targetPath}`,
        targetPath,
      );
    }
    return { canonicalRoot, canonicalTarget };
  } catch (error) {
    if (error instanceof PathBoundaryError) {
      throw error;
    }
    throw new PathBoundaryError(
      'PATH_UNAVAILABLE',
      `Не удалось проверить путь: ${errorMessage(error)}`,
      targetPath,
    );
  }
}

export function isPathInside(rootPath: string, targetPath: string): boolean {
  const relative = path.relative(path.resolve(rootPath), path.resolve(targetPath));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

/** Resolves an existing path or its nearest existing ancestor, preserving a missing suffix. */
export function canonicalizePathWithMissingSuffix(targetPath: string): Promise<string> {
  return canonicalizeTarget(path.resolve(targetPath));
}

async function canonicalizeTarget(targetPath: string): Promise<string> {
  return canonicalizeTargetFrom(targetPath, targetPath, []);
}

async function canonicalizeTargetFrom(
  originalTarget: string,
  cursor: string,
  missingSegments: string[],
): Promise<string> {
  try {
    const canonicalParent = await fs.promises.realpath(cursor);
    return path.join(canonicalParent, ...[...missingSegments].reverse());
  } catch (error) {
    if (!isMissingError(error)) {
      throw new PathBoundaryError(
        'PATH_UNAVAILABLE',
        `Не удалось канонизировать путь: ${errorMessage(error)}`,
        originalTarget,
      );
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      throw new PathBoundaryError(
        'PATH_UNAVAILABLE',
        `Не найден существующий родитель: ${originalTarget}`,
        originalTarget,
      );
    }
    return canonicalizeTargetFrom(originalTarget, parent, [...missingSegments, path.basename(cursor)]);
  }
}

/**
 * Single-pass target validation under an already-canonicalized root using `lstat`
 * per existing segment. Only falls back to `realpath` if the leaf itself is a symlink.
 */
export async function revalidateTargetUnderCanonicalRoot(
  rootPath: string,
  canonicalRoot: string,
  targetPath: string,
): Promise<{ canonicalTarget: string; targetStat?: fs.Stats }> {
  const absoluteRoot = path.resolve(rootPath);
  const absoluteTarget = path.resolve(targetPath);
  assertLexicallyInside(absoluteRoot, absoluteTarget);
  const relativeTarget = path.relative(absoluteRoot, absoluteTarget);
  if (relativeTarget === '') {
    try {
      const stat = await fs.promises.lstat(canonicalRoot);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new PathBoundaryError('PATH_OUTSIDE_ROOT', `Корень конфигурации недопустим: ${canonicalRoot}`, targetPath);
      }
      return { canonicalTarget: canonicalRoot, targetStat: stat };
    } catch (error) {
      if (error instanceof PathBoundaryError) { throw error; }
      throw new PathBoundaryError('PATH_UNAVAILABLE', `Не удалось проверить корень: ${errorMessage(error)}`, targetPath);
    }
  }
  const candidateTarget = path.join(canonicalRoot, relativeTarget);
  if (!isPathInside(canonicalRoot, candidateTarget)) {
    throw new PathBoundaryError('PATH_OUTSIDE_ROOT', `Путь выходит за границы конфигурации: ${targetPath}`, targetPath);
  }
  const relativeParent = path.relative(canonicalRoot, path.dirname(candidateTarget));
  let cursor = canonicalRoot;
  const segments = relativeParent === '' ? [] : relativeParent.split(path.sep);
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(cursor);
    } catch (error) {
      if (isMissingError(error)) {
        return { canonicalTarget: candidateTarget };
      }
      throw new PathBoundaryError('PATH_UNAVAILABLE', `Unable to verify target parent ${cursor}: ${errorMessage(error)}`, candidateTarget);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new PathBoundaryError('PATH_OUTSIDE_ROOT', `Target path contains a non-directory or symbolic-link segment: ${cursor}`, candidateTarget);
    }
  }
  try {
    const targetStat = await fs.promises.lstat(candidateTarget);
    if (targetStat.isSymbolicLink()) {
      const resolved = await assertPathWithinRoot(rootPath, targetPath, canonicalRoot);
      return { canonicalTarget: resolved.canonicalTarget, targetStat };
    }
    return { canonicalTarget: candidateTarget, targetStat };
  } catch (error) {
    if (error instanceof PathBoundaryError) { throw error; }
    if (isMissingError(error)) {
      return { canonicalTarget: candidateTarget };
    }
    throw new PathBoundaryError('PATH_UNAVAILABLE', `Unable to verify target ${candidateTarget}: ${errorMessage(error)}`, candidateTarget);
  }
}

export function assertLexicallyInside(rootPath: string, targetPath: string): void {
  if (!isPathInside(rootPath, targetPath)) {
    throw new PathBoundaryError(
      'PATH_OUTSIDE_ROOT',
      `Путь выходит за границы корня: ${targetPath}`,
      targetPath,
    );
  }
}

export function isSamePath(a: string, b: string): boolean {
  const normA = path.resolve(a);
  const normB = path.resolve(b);
  return process.platform === 'win32'
    ? normA.toLocaleLowerCase() === normB.toLocaleLowerCase()
    : normA === normB;
}

/**
 * Validates that .cdt-journal is located strictly inside the canonical workspace root,
 * is not a symbolic link or junction, and canonicalizes its path.
 */
export async function assertJournalNamespace(
  rootPath: string,
): Promise<{ canonicalRoot: string; canonicalJournalRoot: string }> {
  const absoluteRoot = path.resolve(rootPath);
  let canonicalRoot: string;
  try {
    canonicalRoot = await fs.promises.realpath(absoluteRoot);
  } catch (error) {
    throw new PathBoundaryError(
      'PATH_UNAVAILABLE',
      `Не удалось канонизировать корень конфигурации: ${errorMessage(error)}`,
      rootPath,
    );
  }

  const expectedJournalRoot = path.join(canonicalRoot, '.cdt-journal');
  let stat: fs.Stats | undefined;
  try {
    stat = await fs.promises.lstat(expectedJournalRoot);
  } catch (error) {
    if (!isMissingError(error)) {
      throw new PathBoundaryError(
        'PATH_UNAVAILABLE',
        `Не удалось проверить каталог журнала: ${errorMessage(error)}`,
        expectedJournalRoot,
      );
    }
  }

  if (stat) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new PathBoundaryError(
        'PATH_OUTSIDE_ROOT',
        `Каталог журнала не может быть символической ссылкой или файлом: ${expectedJournalRoot}`,
        expectedJournalRoot,
      );
    }
    const realJournal = await fs.promises.realpath(expectedJournalRoot);
    if (!isSamePath(realJournal, expectedJournalRoot)) {
      throw new PathBoundaryError(
        'PATH_OUTSIDE_ROOT',
        `Каталог журнала выходит за границы корня: ${expectedJournalRoot}`,
        expectedJournalRoot,
      );
    }
  }

  return { canonicalRoot, canonicalJournalRoot: expectedJournalRoot };
}

function isMissingError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

