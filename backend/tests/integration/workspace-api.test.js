'use strict';

/**
 * Integration tests for the workspace REST API and the "run a saved file"
 * endpoint (/api/compile-file).
 *
 * Spins up the Express app via supertest (no real port).
 * The workspace root is redirected to a throw-away temporary directory.
 *
 * Sections:
 *   • /api/workspace/tree     — listing, 404 on missing directory
 *   • /api/workspace/file     — read / write / overwrite / validation
 *   • /api/workspace/dir      — directory creation
 *   • /api/workspace/move     — rename and move
 *   • /api/workspace/entry    — deletion (recursive flag)
 *   • /api/workspace/download — binary download
 *   • /api/workspace/upload   — base64 upload
 *   • security                — traversal and escape attempts
 *   • /api/compile-file       — run a saved file (incl. sibling imports)
 */

const fs   = require('fs');
const os   = require('os');
const path = require('path');

const request = require('supertest');
const app     = require('../../src/server');

let testRoot;

beforeEach(() => {
  testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-api-'));
  process.env.WORKSPACE_DIR = testRoot;
});

afterEach(() => {
  delete process.env.WORKSPACE_DIR;
  if (testRoot) fs.rmSync(testRoot, { recursive: true, force: true });
});

// ═════════════════════════════════════════════════════════════════════════════
// /api/workspace/tree
// ═════════════════════════════════════════════════════════════════════════════

describe('GET /api/workspace/tree', () => {

  test('returns an empty tree for a fresh workspace', async () => {
    const res = await request(app).get('/api/workspace/tree');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.path).toBe('');
    expect(res.body.entries).toEqual([]);
  });

  test('lists files and directories', async () => {
    fs.writeFileSync(path.join(testRoot, 'a.txt'), 'a');
    fs.mkdirSync(path.join(testRoot, 'src'));

    const res = await request(app).get('/api/workspace/tree');
    expect(res.status).toBe(200);
    expect(res.body.entries.map((e) => e.name)).toEqual(['src', 'a.txt']);
    expect(res.body.entries[0].type).toBe('dir');
  });

  test('returns 404 for a missing directory', async () => {
    const res = await request(app).get('/api/workspace/tree?path=ghost');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// /api/workspace/file
// ═════════════════════════════════════════════════════════════════════════════

describe('/api/workspace/file', () => {

  test('saves a file and reads it back', async () => {
    const put = await request(app)
      .put('/api/workspace/file')
      .send({ path: 'src/Main.java', content: 'public class Main {}' });

    expect(put.status).toBe(200);
    expect(put.body.success).toBe(true);
    expect(put.body.path).toBe('src/Main.java');

    const get = await request(app).get('/api/workspace/file?path=src/Main.java');
    expect(get.status).toBe(200);
    expect(get.body.content).toBe('public class Main {}');
  });

  test('overwrites an existing file', async () => {
    await request(app).put('/api/workspace/file').send({ path: 'a.txt', content: 'one' });
    await request(app).put('/api/workspace/file').send({ path: 'a.txt', content: 'two' });

    const get = await request(app).get('/api/workspace/file?path=a.txt');
    expect(get.body.content).toBe('two');
  });

  test('rejects a request without a path', async () => {
    const res = await request(app).put('/api/workspace/file').send({ content: 'x' });
    expect(res.status).toBe(400);
  });

  test('rejects a request with non-string content', async () => {
    const res = await request(app).put('/api/workspace/file').send({ path: 'a.txt', content: 42 });
    expect(res.status).toBe(400);
  });

  test('returns 404 for a missing file', async () => {
    const res = await request(app).get('/api/workspace/file?path=ghost.txt');
    expect(res.status).toBe(404);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// /api/workspace/dir
// ═════════════════════════════════════════════════════════════════════════════

describe('POST /api/workspace/dir', () => {

  test('creates a nested directory tree', async () => {
    const res = await request(app)
      .post('/api/workspace/dir')
      .send({ path: 'src/utils/parsers' });

    expect(res.status).toBe(200);
    expect(res.body.path).toBe('src/utils/parsers');
    expect(fs.statSync(path.join(testRoot, 'src/utils/parsers')).isDirectory()).toBe(true);
  });

  test('rejects an empty path', async () => {
    const res = await request(app).post('/api/workspace/dir').send({ path: '' });
    expect(res.status).toBe(400);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// /api/workspace/move
// ═════════════════════════════════════════════════════════════════════════════

describe('POST /api/workspace/move', () => {

  test('renames a file', async () => {
    fs.writeFileSync(path.join(testRoot, 'old.txt'), 'body');

    const res = await request(app)
      .post('/api/workspace/move')
      .send({ from: 'old.txt', to: 'new.txt' });

    expect(res.status).toBe(200);
    expect(res.body.path).toBe('new.txt');
    expect(fs.existsSync(path.join(testRoot, 'new.txt'))).toBe(true);
  });

  test('moves a file into a sub-directory', async () => {
    fs.writeFileSync(path.join(testRoot, 'old.txt'), 'body');
    fs.mkdirSync(path.join(testRoot, 'target'));

    const res = await request(app)
      .post('/api/workspace/move')
      .send({ from: 'old.txt', to: 'target/old.txt' });

    expect(res.status).toBe(200);
    expect(fs.existsSync(path.join(testRoot, 'target/old.txt'))).toBe(true);
  });

  test('rejects a move without a destination', async () => {
    const res = await request(app).post('/api/workspace/move').send({ from: 'a.txt' });
    expect(res.status).toBe(400);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// DELETE /api/workspace/entry
// ═════════════════════════════════════════════════════════════════════════════

describe('DELETE /api/workspace/entry', () => {

  test('deletes a file', async () => {
    fs.writeFileSync(path.join(testRoot, 'doomed.txt'), 'x');

    const res = await request(app).delete('/api/workspace/entry?path=doomed.txt');
    expect(res.status).toBe(200);
    expect(fs.existsSync(path.join(testRoot, 'doomed.txt'))).toBe(false);
  });

  test('refuses a non-recursive directory delete', async () => {
    fs.mkdirSync(path.join(testRoot, 'dir'));
    fs.writeFileSync(path.join(testRoot, 'dir/a.txt'), 'x');

    const res = await request(app).delete('/api/workspace/entry?path=dir');
    expect(res.status).toBe(400);
    expect(fs.existsSync(path.join(testRoot, 'dir'))).toBe(true);
  });

  test('deletes a directory recursively', async () => {
    fs.mkdirSync(path.join(testRoot, 'dir/nested'), { recursive: true });
    fs.writeFileSync(path.join(testRoot, 'dir/nested/a.txt'), 'x');

    const res = await request(app).delete('/api/workspace/entry?path=dir&recursive=true');
    expect(res.status).toBe(200);
    expect(fs.existsSync(path.join(testRoot, 'dir'))).toBe(false);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/workspace/download
// ═════════════════════════════════════════════════════════════════════════════

describe('GET /api/workspace/download', () => {

  test('serves the file as an attachment', async () => {
    fs.writeFileSync(path.join(testRoot, 'note.txt'), 'download me');

    const res = await request(app).get('/api/workspace/download?path=note.txt');
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('note.txt');
    expect(res.body.toString()).toBe('download me');
  });

  test('returns 404 for a missing file', async () => {
    const res = await request(app).get('/api/workspace/download?path=ghost.txt');
    expect(res.status).toBe(404);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// POST /api/workspace/upload
// ═════════════════════════════════════════════════════════════════════════════

describe('POST /api/workspace/upload', () => {

  test('stores an uploaded file', async () => {
    const res = await request(app)
      .post('/api/workspace/upload')
      .send({
        path         : 'uploads',
        name         : 'note.txt',
        contentBase64: Buffer.from('uploaded body').toString('base64'),
      });

    expect(res.status).toBe(200);
    expect(res.body.path).toBe('uploads/note.txt');
    expect(fs.readFileSync(path.join(testRoot, 'uploads/note.txt'), 'utf8')).toBe('uploaded body');
  });

  test('rejects an upload without a name', async () => {
    const res = await request(app)
      .post('/api/workspace/upload')
      .send({ path: '', contentBase64: 'aGk=' });
    expect(res.status).toBe(400);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// SECURITY
// ═════════════════════════════════════════════════════════════════════════════

describe('/api/workspace — security', () => {

  test('rejects path traversal on read', async () => {
    const res = await request(app).get('/api/workspace/file?path=../../etc/passwd');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('rejects path traversal on write', async () => {
    const res = await request(app)
      .put('/api/workspace/file')
      .send({ path: '../escape.txt', content: 'x' });
    expect(res.status).toBe(400);
  });

  test('rejects absolute paths', async () => {
    const res = await request(app).get('/api/workspace/file?path=/etc/passwd');
    expect(res.status).toBe(400);
  });

  test('refuses to follow a symlink out of the workspace', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-api-outside-'));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'top secret');
    fs.symlinkSync(outside, path.join(testRoot, 'link'), 'dir');

    const res = await request(app).get('/api/workspace/file?path=link/secret.txt');
    expect(res.status).toBe(403);

    fs.rmSync(outside, { recursive: true, force: true });
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// POST /api/compile-file
// ═════════════════════════════════════════════════════════════════════════════

describe('POST /api/compile-file', () => {

  test('runs a saved Python file', async () => {
    await request(app)
      .put('/api/workspace/file')
      .send({ path: 'hello.py', content: 'print("Hello from the workspace!")' });

    const res = await request(app)
      .post('/api/compile-file')
      .send({ path: 'hello.py' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.output.trim()).toBe('Hello from the workspace!');
    expect(res.body.stage).toBe('execution');
    expect(res.body.language).toBe('python');
  });

  test('runs a saved file that imports a sibling module', async () => {
    await request(app)
      .put('/api/workspace/file')
      .send({ path: 'pkg/helper.py', content: 'def greet():\n    return "hi from helper"' });

    await request(app)
      .put('/api/workspace/file')
      .send({ path: 'pkg/main.py', content: 'from helper import greet\nprint(greet())' });

    const res = await request(app)
      .post('/api/compile-file')
      .send({ path: 'pkg/main.py' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.output.trim()).toBe('hi from helper');
  });

  test('passes stdin to a saved file', async () => {
    await request(app)
      .put('/api/workspace/file')
      .send({ path: 'echo.py', content: 'name = input()\nprint(f"Hello, {name}!")' });

    const res = await request(app)
      .post('/api/compile-file')
      .send({ path: 'echo.py', stdin: 'Alice' });

    expect(res.status).toBe(200);
    expect(res.body.output.trim()).toBe('Hello, Alice!');
  });

  test('compiles a saved C file that includes a sibling header', async () => {
    await request(app)
      .put('/api/workspace/file')
      .send({ path: 'lib/greet.h', content: '#define GREET "hi from header"' });

    await request(app)
      .put('/api/workspace/file')
      .send({
        path   : 'lib/main.c',
        content: '#include <stdio.h>\n#include "greet.h"\nint main(){ printf("%s\\n", GREET); return 0; }',
      });

    const res = await request(app)
      .post('/api/compile-file')
      .send({ path: 'lib/main.c' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.output.trim()).toBe('hi from header');
  });

  test('rejects a request without a path', async () => {
    const res = await request(app).post('/api/compile-file').send({});
    expect(res.status).toBe(400);
  });

  test('returns 404 for a file that does not exist', async () => {
    const res = await request(app).post('/api/compile-file').send({ path: 'ghost.py' });
    expect(res.status).toBe(404);
  });

  test('rejects a file with an unsupported extension', async () => {
    await request(app)
      .put('/api/workspace/file')
      .send({ path: 'notes.txt', content: 'just text' });

    const res = await request(app).post('/api/compile-file').send({ path: 'notes.txt' });
    expect(res.status).toBe(400);
  });

  test('leaves no build artifacts in the workspace', async () => {
    await request(app)
      .put('/api/workspace/file')
      .send({
        path   : 'main.c',
        content: '#include <stdio.h>\nint main(){ printf("x\\n"); return 0; }',
      });

    await request(app).post('/api/compile-file').send({ path: 'main.c' });

    const entries = fs.readdirSync(testRoot);
    expect(entries).toEqual(['main.c']);
  });
});
