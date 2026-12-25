'use strict';

/**
 * workspace.js — Persistent storage layer for user program files.
 *
 * Every file the user saves lives under a single workspace root:
 *
 *   container : /app/workspace      (mapped from the host via a docker volume)
 *   local dev : <repo>/workspace
 *
 * The root is controlled by the WORKSPACE_DIR environment variable and is
 * resolved lazily on every call, so tests can point it at a temporary
 * directory without restarting the process.
 *
 * ─── Security model ────────────────────────────────────────────────────────────
 * Every public function takes a *workspace-relative* path. The path is put
 * through four independent gates before it ever reaches the filesystem:
 *
 *   1. Shape gate     — rejects absolute paths, `..` segments and NUL bytes.
 *   2. Containment    — `path.resolve(root, rel)` must stay inside the root.
 *   3. Symlink gate   — the nearest existing ancestor of the target is
 *                       `realpath`-ed and must still be inside the root, so a
 *                       symlink planted inside the workspace cannot point out.
 *   4. Size gate      — a single file may not exceed MAX_FILE_BYTES.
 *
 * Writes are atomic (temp file + rename) so a crashed request can never leave
 * a half-written source file behind.
 */

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');

// ── Constants ─────────────────────────────────────────────────────────────────
const MAX_FILE_BYTES = 200 * 1024;   // 200 KB per file
const DEFAULT_ROOT   = path.join(__dirname, '..', '..', 'workspace');

// ── Errors ────────────────────────────────────────────────────────────────────

/**
 * Error carrying an HTTP status code so the route layer can translate it
 * into a response without re-deriving the meaning of the failure.
 */
class WorkspaceError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name       = 'WorkspaceError';
    this.statusCode = statusCode;
  }
}

// ── Root resolution ───────────────────────────────────────────────────────────

/** Absolute path of the workspace root (resolved lazily, env-overridable). */
function workspaceRoot() {
  const raw = process.env.WORKSPACE_DIR && process.env.WORKSPACE_DIR.trim()
    ? process.env.WORKSPACE_DIR
    : DEFAULT_ROOT;
  return path.resolve(raw);
}

/** Create the workspace root if it does not exist yet, and return it. */
async function ensureRoot() {
  const root = workspaceRoot();
  await fs.promises.mkdir(root, { recursive: true });
  return root;
}

// ── Path safety ───────────────────────────────────────────────────────────────

/**
 * Gate 1 + 2 — normalise a workspace-relative path and prove it stays inside
 * the workspace root.
 *
 * @param {string} relPath
 * @returns {{ rel: string, abs: string }}  rel uses '/' separators, abs is absolute.
 */
function resolveSafe(relPath) {
  if (typeof relPath !== 'string') {
    throw new WorkspaceError('Path must be a string.', 400);
  }

  const raw = relPath.trim();

  if (raw.includes('\0')) {
    throw new WorkspaceError('Path contains an illegal character.', 400);
  }
  if (path.isAbsolute(raw) || /^[a-zA-Z]:[\\/]/.test(raw)) {
    throw new WorkspaceError('Absolute paths are not allowed.', 400);
  }

  const segments = raw
    .split(/[\\/]+/)
    .filter((s) => s.length > 0 && s !== '.');

  if (segments.some((s) => s === '..')) {
    throw new WorkspaceError('Parent directory traversal is not allowed.', 400);
  }
  if (segments.length === 0) {
    return { rel: '', abs: workspaceRoot() };
  }
  if (segments.length > 32) {
    throw new WorkspaceError('Path is too deeply nested.', 400);
  }

  const rel = segments.join('/');
  const root = workspaceRoot();
  const abs  = path.resolve(root, ...segments);

  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new WorkspaceError('Path escapes the workspace root.', 403);
  }

  return { rel, abs };
}

/**
 * Gate 3 — make sure the real (symlink-resolved) location of `abs` is still
 * inside the workspace root.
 *
 * When `abs` does not exist yet we walk up to the nearest existing ancestor
 * and resolve that instead: it covers symlinks planted in the existing prefix
 * of the path.
 */
async function assertRealPathInside(abs) {
  const root = await ensureRoot();

  let realRoot;
  try {
    realRoot = await fs.promises.realpath(root);
  } catch {
    realRoot = root;
  }

  let probe = abs;
  for (;;) {
    let real;
    try {
      real = await fs.promises.realpath(probe);
    } catch (err) {
      // ENOENT / ENOTDIR — the path does not exist (yet); check the parent.
      const parent = path.dirname(probe);
      if (parent === probe) return;           // reached the filesystem root
      probe = parent;
      continue;
    }

    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
      throw new WorkspaceError(
        'Path escapes the workspace root through a symbolic link.', 403
      );
    }
    return;
  }
}

// ── Listing ───────────────────────────────────────────────────────────────────

/**
 * List the direct children of a directory.
 *
 * @param {string} relPath  workspace-relative directory (empty = root)
 * @returns {Promise<{ path: string, entries: Array<Object> }>}
 */
async function listDir(relPath = '') {
  const { rel, abs } = resolveSafe(relPath);
  await assertRealPathInside(abs);

  let dirents;
  try {
    dirents = await fs.promises.readdir(abs, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new WorkspaceError('Directory not found.', 404);
    }
    if (err.code === 'ENOTDIR') {
      throw new WorkspaceError('Path is not a directory.', 400);
    }
    throw err;
  }

  const entries = [];
  for (const dirent of dirents) {
    // Skip our own atomic-write temp files.
    if (dirent.name.startsWith('.tmp-')) continue;

    const childAbs = path.join(abs, dirent.name);
    let size = 0;
    let mtime = 0;

    try {
      const stat = await fs.promises.lstat(childAbs);
      size  = stat.size;
      mtime = stat.mtimeMs;
    } catch {
      // Entry vanished between readdir and lstat — report it without stats.
    }

    entries.push({
      name  : dirent.name,
      path  : rel ? `${rel}/${dirent.name}` : dirent.name,
      type  : dirent.isDirectory() ? 'dir' : 'file',
      size,
      mtime,
      ext   : dirent.isDirectory() ? '' : path.extname(dirent.name).slice(1).toLowerCase(),
    });
  }

  // Directories first, then files — both alphabetically.
  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return { path: rel, entries };
}

// ── Reading ───────────────────────────────────────────────────────────────────

/**
 * Read a text file from the workspace.
 *
 * @param {string} relPath
 * @returns {Promise<{ path: string, content: string, size: number, mtime: number }>}
 */
async function readFile(relPath) {
  const { rel, abs } = resolveSafe(relPath);
  if (!rel) {
    throw new WorkspaceError('File path is required.', 400);
  }
  await assertRealPathInside(abs);

  let stat;
  try {
    stat = await fs.promises.stat(abs);
  } catch (err) {
    if (err.code === 'ENOENT') throw new WorkspaceError('File not found.', 404);
    throw err;
  }

  if (stat.isDirectory()) {
    throw new WorkspaceError('Path is a directory, not a file.', 400);
  }
  if (stat.size > MAX_FILE_BYTES) {
    throw new WorkspaceError('File exceeds the 200 KB limit.', 413);
  }

  const buffer = await fs.promises.readFile(abs);

  // Reject binaries — the editor can only display text.
  if (buffer.includes(0)) {
    throw new WorkspaceError('Binary files cannot be opened in the editor.', 400);
  }

  return {
    path  : rel,
    content: buffer.toString('utf8'),
    size  : stat.size,
    mtime : stat.mtimeMs,
  };
}

// ── Writing ───────────────────────────────────────────────────────────────────

/**
 * Create or overwrite a file, creating any missing parent directories.
 *
 * @param {string} relPath
 * @param {string} content
 * @returns {Promise<{ path: string, size: number, mtime: number }>}
 */
async function writeFile(relPath, content) {
  if (typeof content !== 'string') {
    throw new WorkspaceError('File content must be a string.', 400);
  }
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MAX_FILE_BYTES) {
    throw new WorkspaceError('File exceeds the 200 KB limit.', 413);
  }

  const { rel, abs } = resolveSafe(relPath);
  if (!rel) {
    throw new WorkspaceError('File path is required.', 400);
  }
  await assertRealPathInside(abs);

  const dir = path.dirname(abs);
  await fs.promises.mkdir(dir, { recursive: true });
  // Re-check after mkdir: a symlinked parent could have been created above.
  await assertRealPathInside(dir);

  // Atomic write: write to a sibling temp file, then rename over the target.
  const tmp = path.join(dir, `.tmp-${crypto.randomUUID()}`);
  try {
    await fs.promises.writeFile(tmp, content, 'utf8');
    await fs.promises.rename(tmp, abs);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }

  const stat = await fs.promises.stat(abs);
  return { path: rel, size: stat.size, mtime: stat.mtimeMs };
}

// ── Directory creation ────────────────────────────────────────────────────────

/**
 * Create a directory (recursively). Existing directories are not an error.
 *
 * @param {string} relPath
 * @returns {Promise<{ path: string }>}
 */
async function makeDirectory(relPath) {
  const { rel, abs } = resolveSafe(relPath);
  if (!rel) {
    throw new WorkspaceError('Directory path is required.', 400);
  }
  await assertRealPathInside(abs);

  try {
    await fs.promises.mkdir(abs, { recursive: true });
  } catch (err) {
    if (err.code === 'EEXIST') {
      const stat = await fs.promises.lstat(abs);
      if (stat.isDirectory()) return { path: rel };
      throw new WorkspaceError('A file with that name already exists.', 409);
    }
    throw err;
  }

  await assertRealPathInside(abs);
  return { path: rel };
}

// ── Move / rename ─────────────────────────────────────────────────────────────

/**
 * Rename or move a file/directory.
 *
 * @param {string} fromRel
 * @param {string} toRel
 * @returns {Promise<{ path: string }>}
 */
async function moveEntry(fromRel, toRel) {
  const from = resolveSafe(fromRel);
  const to   = resolveSafe(toRel);

  if (!from.rel) {
    throw new WorkspaceError('The workspace root cannot be moved.', 400);
  }
  if (!to.rel) {
    throw new WorkspaceError('Destination path is required.', 400);
  }
  if (from.rel === to.rel) {
    return { path: to.rel };
  }
  if (to.rel.startsWith(from.rel + '/')) {
    throw new WorkspaceError('A directory cannot be moved into itself.', 400);
  }

  await assertRealPathInside(from.abs);
  await assertRealPathInside(to.abs);

  // Make sure the source really exists.
  try {
    await fs.promises.lstat(from.abs);
  } catch (err) {
    if (err.code === 'ENOENT') throw new WorkspaceError('Source not found.', 404);
    throw err;
  }

  await fs.promises.mkdir(path.dirname(to.abs), { recursive: true });
  await assertRealPathInside(path.dirname(to.abs));

  try {
    await fs.promises.rename(from.abs, to.abs);
  } catch (err) {
    if (err.code === 'EXDEV') {
      // Different filesystems — fall back to copy + delete (files only).
      const stat = await fs.promises.lstat(from.abs);
      if (stat.isDirectory()) {
        await fs.promises.cp(from.abs, to.abs, { recursive: true });
        await fs.promises.rm(from.abs, { recursive: true, force: true });
      } else {
        await fs.promises.copyFile(from.abs, to.abs);
        await fs.promises.rm(from.abs, { force: true });
      }
    } else if (err.code === 'EISDIR' || err.code === 'ENOTEMPTY') {
      throw new WorkspaceError('Destination already exists.', 409);
    } else {
      throw err;
    }
  }

  return { path: to.rel };
}

// ── Deletion ──────────────────────────────────────────────────────────────────

/**
 * Delete a file, or a directory (recursively when `recursive` is true).
 *
 * @param {string} relPath
 * @param {{ recursive?: boolean }} [options]
 * @returns {Promise<{ path: string }>}
 */
async function removeEntry(relPath, options = {}) {
  const { recursive = false } = options;
  const { rel, abs } = resolveSafe(relPath);

  if (!rel) {
    throw new WorkspaceError('The workspace root cannot be deleted.', 400);
  }
  await assertRealPathInside(abs);

  let stat;
  try {
    stat = await fs.promises.lstat(abs);
  } catch (err) {
    if (err.code === 'ENOENT') throw new WorkspaceError('Entry not found.', 404);
    throw err;
  }

  if (stat.isDirectory()) {
    if (!recursive) {
      throw new WorkspaceError(
        'Directory is not empty — pass recursive=true to delete it.', 400
      );
    }
    await fs.promises.rm(abs, { recursive: true, force: true });
  } else {
    await fs.promises.rm(abs, { force: true });
  }

  return { path: rel };
}

/**
 * Read a file as raw bytes — used by the download endpoint, which must be
 * able to serve binary payloads that the editor refuses to open.
 *
 * @param {string} relPath
 * @returns {Promise<{ path: string, name: string, buffer: Buffer }>}
 */
async function readFileRaw(relPath) {
  const { rel, abs } = resolveSafe(relPath);
  if (!rel) {
    throw new WorkspaceError('File path is required.', 400);
  }
  await assertRealPathInside(abs);

  let stat;
  try {
    stat = await fs.promises.stat(abs);
  } catch (err) {
    if (err.code === 'ENOENT') throw new WorkspaceError('File not found.', 404);
    throw err;
  }
  if (stat.isDirectory()) {
    throw new WorkspaceError('Path is a directory, not a file.', 400);
  }
  if (stat.size > MAX_FILE_BYTES) {
    throw new WorkspaceError('File exceeds the 200 KB limit.', 413);
  }

  return {
    path  : rel,
    name  : path.basename(abs),
    buffer: await fs.promises.readFile(abs),
  };
}

/**
 * Store an uploaded file inside a workspace directory.
 *
 * @param {string} dirRel   target directory (empty = workspace root)
 * @param {string} name     file name (must be a plain name, no separators)
 * @param {Buffer} buffer   file content
 * @returns {Promise<{ path: string, size: number }>}
 */
async function storeUpload(dirRel, name, buffer) {
  if (typeof name !== 'string' || !name.trim()) {
    throw new WorkspaceError('File name is required.', 400);
  }
  const cleanName = name.trim();
  if (cleanName.includes('/') || cleanName.includes('\\') || cleanName.includes('\0')) {
    throw new WorkspaceError('Invalid file name.', 400);
  }
  if (cleanName === '.' || cleanName === '..') {
    throw new WorkspaceError('Invalid file name.', 400);
  }
  if (buffer.length > MAX_FILE_BYTES) {
    throw new WorkspaceError('File exceeds the 200 KB limit.', 413);
  }

  const dir = resolveSafe(dirRel);
  await assertRealPathInside(dir.abs);
  await fs.promises.mkdir(dir.abs, { recursive: true });
  await assertRealPathInside(dir.abs);

  const abs = path.join(dir.abs, cleanName);
  const rel = dir.rel ? `${dir.rel}/${cleanName}` : cleanName;

  await fs.promises.writeFile(abs, buffer);
  const stat = await fs.promises.stat(abs);
  return { path: rel, size: stat.size };
}

// ── Metadata ──────────────────────────────────────────────────────────────────

/**
 * Metadata for a single entry (used to refresh the tree after a change).
 *
 * @param {string} relPath
 * @returns {Promise<Object>}
 */
async function statEntry(relPath) {
  const { rel, abs } = resolveSafe(relPath);
  await assertRealPathInside(abs);

  let stat;
  try {
    stat = await fs.promises.lstat(abs);
  } catch (err) {
    if (err.code === 'ENOENT') throw new WorkspaceError('Entry not found.', 404);
    throw err;
  }

  return {
    path : rel,
    name : path.basename(abs),
    type : stat.isDirectory() ? 'dir' : 'file',
    size : stat.size,
    mtime: stat.mtimeMs,
  };
}

module.exports = {
  WORKSPACE_ROOT_DEFAULT : DEFAULT_ROOT,
  MAX_FILE_BYTES,
  WorkspaceError,
  workspaceRoot,
  ensureRoot,
  resolveSafe,
  listDir,
  readFile,
  readFileRaw,
  storeUpload,
  writeFile,
  makeDirectory,
  moveEntry,
  removeEntry,
  statEntry,
};
