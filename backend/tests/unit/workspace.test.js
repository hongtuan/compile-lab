'use strict';

/**
 * Unit tests for workspace.js — the persistent user-file storage layer.
 *
 * The tests point WORKSPACE_DIR at a throw-away temporary directory so they
 * never touch a real workspace.
 *
 * Sections:
 *   • path safety      — traversal, absolute paths, symlink escapes
 *   • listing          — directories first, lazy loading, empty dirs
 *   • reading          — text files, binary rejection, size limit, 404
 *   • writing          — create, overwrite, nested parents, atomicity
 *   • directories       — recursive creation, existing directory
 *   • move / rename    — rename, cross-directory move, self-move guard
 *   • deletion          — files, recursive directories, root protection
 *   • upload           — base64 upload into a directory
 */

const fs   = require('fs');
const os   = require('os');
const path = require('path');

const ws = require('../../src/workspace');

// ── Test harness ─────────────────────────────────────────────────────────────

let testRoot;

/** Create an isolated workspace root for the current test. */
function freshRoot() {
  testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-test-'));
  process.env.WORKSPACE_DIR = testRoot;
  return testRoot;
}

/** Write a file relative to the workspace root, creating parents. */
function writeRel(relPath, content) {
  const abs = path.join(testRoot, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return abs;
}

beforeEach(() => {
  freshRoot();
});

afterEach(() => {
  delete process.env.WORKSPACE_DIR;
  if (testRoot) {
    fs.rmSync(testRoot, { recursive: true, force: true });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// PATH SAFETY
// ═════════════════════════════════════════════════════════════════════════════

describe('workspace — path safety', () => {

  test('rejects parent-directory traversal', async () => {
    await expect(ws.listDir('../etc')).rejects.toThrow(/traversal/i);
    await expect(ws.readFile('../../etc/passwd')).rejects.toThrow(/traversal/i);
    await expect(ws.writeFile('../escape.txt', 'x')).rejects.toThrow(/traversal/i);
  });

  test('rejects absolute paths', async () => {
    await expect(ws.listDir('/etc')).rejects.toThrow(/absolute/i);
    await expect(ws.readFile('/etc/passwd')).rejects.toThrow(/absolute/i);
  });

  test('rejects paths containing a NUL byte', async () => {
    await expect(ws.readFile('bad\0name.txt')).rejects.toThrow(/illegal/i);
  });

  test('rejects a symlink that points outside the workspace', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-outside-'));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'top secret', 'utf8');

    const link = path.join(testRoot, 'escape-link');
    fs.symlinkSync(outside, link, 'dir');

    // The link itself resolves outside → refused.
    await expect(ws.listDir('escape-link')).rejects.toThrow(/symbolic link/i);
    await expect(ws.readFile('escape-link/secret.txt')).rejects.toThrow(/symbolic link/i);

    fs.rmSync(outside, { recursive: true, force: true });
  });

  test('rejects escaping through a symlinked parent directory', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-outside-'));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'top secret', 'utf8');

    fs.symlinkSync(outside, path.join(testRoot, 'link'), 'dir');

    await expect(ws.readFile('link/secret.txt')).rejects.toThrow(/symbolic link/i);

    fs.rmSync(outside, { recursive: true, force: true });
  });

  test('rejects deleting or moving the workspace root', async () => {
    await expect(ws.removeEntry('')).rejects.toThrow(/root/i);
    await expect(ws.moveEntry('', 'elsewhere')).rejects.toThrow(/root/i);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// LISTING
// ═════════════════════════════════════════════════════════════════════════════

describe('workspace — listing', () => {

  test('returns an empty entry list for an empty root', async () => {
    const result = await ws.listDir('');
    expect(result.path).toBe('');
    expect(result.entries).toEqual([]);
  });

  test('lists directories before files, each alphabetically', async () => {
    writeRel('zeta.txt', 'z');
    writeRel('alpha.txt', 'a');
    fs.mkdirSync(path.join(testRoot, 'src'));
    fs.mkdirSync(path.join(testRoot, 'docs'));

    const { entries } = await ws.listDir('');

    expect(entries.map((e) => e.name)).toEqual(['docs', 'src', 'alpha.txt', 'zeta.txt']);
    expect(entries[0].type).toBe('dir');
    expect(entries[2].type).toBe('file');
    expect(entries[2].size).toBe(1);
    expect(entries[2].ext).toBe('txt');
  });

  test('returns the workspace-relative path of each entry', async () => {
    writeRel('src/util/helper.py', 'x = 1');

    const { entries } = await ws.listDir('src/util');
    expect(entries).toHaveLength(1);
    expect(entries[0].path).toBe('src/util/helper.py');
  });

  test('throws 404 for a missing directory', async () => {
    await expect(ws.listDir('nope')).rejects.toThrow(/not found/i);
  });

  test('throws 400 when the path is a file, not a directory', async () => {
    writeRel('a.txt', 'x');
    await expect(ws.listDir('a.txt')).rejects.toThrow(/not a directory/i);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// READING
// ═════════════════════════════════════════════════════════════════════════════

describe('workspace — reading', () => {

  test('reads a text file', async () => {
    writeRel('src/Main.java', 'public class Main {}');

    const result = await ws.readFile('src/Main.java');
    expect(result.path).toBe('src/Main.java');
    expect(result.content).toBe('public class Main {}');
    expect(result.size).toBe(20);
    expect(result.mtime).toBeGreaterThan(0);
  });

  test('throws 404 for a missing file', async () => {
    await expect(ws.readFile('missing.txt')).rejects.toThrow(/not found/i);
  });

  test('rejects binary files', async () => {
    const abs = path.join(testRoot, 'binary.bin');
    fs.writeFileSync(abs, Buffer.from([0x00, 0x01, 0x02, 0x00]));

    await expect(ws.readFile('binary.bin')).rejects.toThrow(/binary/i);
  });

  test('rejects files above the 200 KB limit', async () => {
    const abs = path.join(testRoot, 'big.txt');
    fs.writeFileSync(abs, 'a'.repeat(ws.MAX_FILE_BYTES + 1));

    await expect(ws.readFile('big.txt')).rejects.toThrow(/200 KB/i);
  });

  test('rejects reading a directory as a file', async () => {
    fs.mkdirSync(path.join(testRoot, 'adir'));
    await expect(ws.readFile('adir')).rejects.toThrow(/directory/i);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// WRITING
// ═════════════════════════════════════════════════════════════════════════════

describe('workspace — writing', () => {

  test('creates a new file', async () => {
    const result = await ws.writeFile('hello.txt', 'hello');
    expect(result.path).toBe('hello.txt');
    expect(fs.readFileSync(path.join(testRoot, 'hello.txt'), 'utf8')).toBe('hello');
  });

  test('overwrites an existing file', async () => {
    writeRel('hello.txt', 'old');
    await ws.writeFile('hello.txt', 'new');
    expect(fs.readFileSync(path.join(testRoot, 'hello.txt'), 'utf8')).toBe('new');
  });

  test('creates missing parent directories on write', async () => {
    await ws.writeFile('a/b/c/deep.txt', 'deep');
    expect(fs.readFileSync(path.join(testRoot, 'a/b/c/deep.txt'), 'utf8')).toBe('deep');
  });

  test('leaves no temp files behind', async () => {
    await ws.writeFile('hello.txt', 'hello');
    const leftovers = fs.readdirSync(testRoot).filter((n) => n.startsWith('.tmp-'));
    expect(leftovers).toEqual([]);
  });

  test('rejects non-string content', async () => {
    await expect(ws.writeFile('x.txt', 42)).rejects.toThrow(/string/i);
  });

  test('rejects content above the 200 KB limit', async () => {
    await expect(ws.writeFile('big.txt', 'a'.repeat(ws.MAX_FILE_BYTES + 1)))
      .rejects.toThrow(/200 KB/i);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// DIRECTORY CREATION
// ═════════════════════════════════════════════════════════════════════════════

describe('workspace — directory creation', () => {

  test('creates a nested directory tree', async () => {
    const result = await ws.makeDirectory('src/utils/parsers');
    expect(result.path).toBe('src/utils/parsers');
    expect(fs.statSync(path.join(testRoot, 'src/utils/parsers')).isDirectory()).toBe(true);
  });

  test('is idempotent for an existing directory', async () => {
    await ws.makeDirectory('src');
    await expect(ws.makeDirectory('src')).resolves.toEqual({ path: 'src' });
  });

  test('fails when a file already occupies the path', async () => {
    writeRel('taken.txt', 'x');
    await expect(ws.makeDirectory('taken.txt')).rejects.toThrow(/already exists/i);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// MOVE / RENAME
// ═════════════════════════════════════════════════════════════════════════════

describe('workspace — move and rename', () => {

  test('renames a file in place', async () => {
    writeRel('old.txt', 'content');
    await ws.moveEntry('old.txt', 'new.txt');
    expect(fs.existsSync(path.join(testRoot, 'old.txt'))).toBe(false);
    expect(fs.readFileSync(path.join(testRoot, 'new.txt'), 'utf8')).toBe('content');
  });

  test('moves a file into another directory', async () => {
    writeRel('old.txt', 'content');
    fs.mkdirSync(path.join(testRoot, 'target'));

    const result = await ws.moveEntry('old.txt', 'target/old.txt');
    expect(result.path).toBe('target/old.txt');
    expect(fs.readFileSync(path.join(testRoot, 'target/old.txt'), 'utf8')).toBe('content');
  });

  test('moves a whole directory', async () => {
    writeRel('src/a.txt', 'a');
    await ws.moveEntry('src', 'lib');
    expect(fs.readFileSync(path.join(testRoot, 'lib/a.txt'), 'utf8')).toBe('a');
  });

  test('refuses to move a directory into itself', async () => {
    fs.mkdirSync(path.join(testRoot, 'src'));
    await expect(ws.moveEntry('src', 'src/inner')).rejects.toThrow(/into itself/i);
  });

  test('throws 404 when the source does not exist', async () => {
    await expect(ws.moveEntry('nope.txt', 'other.txt')).rejects.toThrow(/not found/i);
  });

  // A file name with Chinese characters used to be reported as "renamed
  // into core.<pid>" — that was actually the user's own program dumping
  // core into the workspace, but the rename path itself has to carry
  // non-ASCII names without mangling them.
  test('renames a file whose name contains Chinese characters', async () => {
    writeRel('素数排序.c', 'int main(){return 0;}');
    const result = await ws.moveEntry('素数排序.c', '16进制转换10进制.c');

    expect(result.path).toBe('16进制转换10进制.c');
    expect(fs.existsSync(path.join(testRoot, '素数排序.c'))).toBe(false);
    expect(fs.readFileSync(path.join(testRoot, '16进制转换10进制.c'), 'utf8'))
      .toBe('int main(){return 0;}');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// DELETION
// ═════════════════════════════════════════════════════════════════════════════

describe('workspace — deletion', () => {

  test('deletes a file', async () => {
    writeRel('doomed.txt', 'x');
    await ws.removeEntry('doomed.txt');
    expect(fs.existsSync(path.join(testRoot, 'doomed.txt'))).toBe(false);
  });

  test('refuses to delete a non-empty directory without recursive=true', async () => {
    writeRel('dir/a.txt', 'x');
    await expect(ws.removeEntry('dir')).rejects.toThrow(/recursive/i);
  });

  test('deletes a directory recursively', async () => {
    writeRel('dir/nested/a.txt', 'x');
    await ws.removeEntry('dir', { recursive: true });
    expect(fs.existsSync(path.join(testRoot, 'dir'))).toBe(false);
  });

  test('throws 404 when the entry does not exist', async () => {
    await expect(ws.removeEntry('ghost.txt')).rejects.toThrow(/not found/i);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// UPLOAD
// ═════════════════════════════════════════════════════════════════════════════

describe('workspace — upload', () => {

  test('stores an uploaded file inside a directory', async () => {
    const buffer = Buffer.from('file body', 'utf8');
    const result = await ws.storeUpload('uploads', 'note.txt', buffer);

    expect(result.path).toBe('uploads/note.txt');
    expect(fs.readFileSync(path.join(testRoot, 'uploads/note.txt'), 'utf8')).toBe('file body');
  });

  test('stores an upload in the workspace root', async () => {
    const result = await ws.storeUpload('', 'root.txt', Buffer.from('x'));
    expect(result.path).toBe('root.txt');
  });

  test('rejects a file name containing a path separator', async () => {
    await expect(ws.storeUpload('', '../evil.txt', Buffer.from('x')))
      .rejects.toThrow(/invalid file name/i);
    await expect(ws.storeUpload('', 'sub/evil.txt', Buffer.from('x')))
      .rejects.toThrow(/invalid file name/i);
  });

  test('rejects an upload above the size limit', async () => {
    await expect(ws.storeUpload('', 'big.txt', Buffer.alloc(ws.MAX_FILE_BYTES + 1)))
      .rejects.toThrow(/200 KB/i);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// METADATA
// ═════════════════════════════════════════════════════════════════════════════

describe('workspace — metadata', () => {

  test('reports type, size and mtime of a file', async () => {
    writeRel('src/Main.java', 'abc');
    const stat = await ws.statEntry('src/Main.java');
    expect(stat.type).toBe('file');
    expect(stat.name).toBe('Main.java');
    expect(stat.size).toBe(3);
  });

  test('reports the type of a directory', async () => {
    fs.mkdirSync(path.join(testRoot, 'adir'));
    const stat = await ws.statEntry('adir');
    expect(stat.type).toBe('dir');
  });
});
