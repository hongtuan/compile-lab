'use strict';

/**
 * compiler.js  —  Multi-language execution engine.
 *
 * Supported languages and their pipelines:
 *   java       → javac <ClassName>.java  → java -cp <dir> <ClassName>
 *   python     → python3 program.py      (interpreted; no compile step)
 *   c          → gcc program.c -o program -lm  → ./program
 *   cpp        → g++ program.cpp -o program    → ./program
 *   javascript → node program.js               (interpreted; no compile step)
 *   typescript → tsc --strict … program.ts → node program.js
 *
 * ─── One pipeline, two entry points ───────────────────────────────────────────
 * Every language runs through the SAME `runPipeline()` implementation. The
 * pipeline is parameterised by two directories:
 *
 *   workDir — the working directory of the child processes.
 *             • scratch mode: the temp dir (source + artifacts together)
 *             • file mode  : the directory the saved file lives in, so the
 *                             program can `import` / `#include` its neighbours
 *   outDir  — where compile artifacts are written.
 *             • scratch mode: the temp dir
 *             • file mode  : a throw-away temp dir, so the user's workspace
 *                             never collects .class files or binaries
 *
 *   compileAndRun(sourceCode, ...)   → scratch mode (unchanged legacy flow)
 *   compileAndRunFile(absPath, ...)  → file mode (runs a file saved in the
 *                                      workspace, in place)
 *
 * Security notes:
 *   - spawn() with shell:false prevents shell injection on all paths.
 *   - JVM flags: -Xmx256m limits heap; -Xss512k limits stack depth.
 *   - Output is capped at MAX_OUTPUT_BYTES (100 KB) to prevent exhaustion.
 *   - UUID-namespaced temp dirs prevent filename/race collisions.
 *   - 5-second SIGKILL timeout kills infinite loops in every language.
 *   - temp dir is always deleted after response is sent.
 *
 * strictWarnings (C / C++ only):
 *   When options.strictWarnings === true, -Wall is appended to the gcc/g++
 *   compile command so that common warnings are surfaced to the user.
 *   Warnings do NOT block execution — the binary is still built and run,
 *   and warning text is forwarded alongside the program's output.
 *   All other languages silently ignore this option.
 */

const { spawn }      = require('child_process');
const crypto         = require('crypto');
const fs             = require('fs');
const path           = require('path');
const os             = require('os');
const { v4: uuidv4 } = require('uuid');

// ── Constants ─────────────────────────────────────────────────────────────────
const COMPILE_TIMEOUT_MS = 10_000;  // javac / gcc / g++ / tsc get 10 s
const RUN_TIMEOUT_MS     =  5_000;  // execution gets  5 s  (kills infinite loops)
const MAX_OUTPUT_BYTES   = 100_000; // 100 KB combined stdout+stderr cap
const TEMP_ROOT = os.tmpdir();
console.log(`[Compiler] Initialized. Using temp directory: ${TEMP_ROOT}`);

const SUPPORTED_LANGUAGES = ['java', 'python', 'c', 'cpp', 'javascript', 'typescript'];

/**
 * File extension → language, used by the "run a saved file" flow.
 * The first extension of a multi-part name wins (e.g. `.cpp` before `.c`).
 */
const LANGUAGE_BY_EXT = {
  java      : 'java',
  py        : 'python',
  c         : 'c',
  cpp       : 'cpp',
  cc        : 'cpp',
  cxx       : 'cpp',
  'c++'     : 'cpp',
  js        : 'javascript',
  mjs       : 'javascript',
  cjs       : 'javascript',
  ts        : 'typescript',
};

// ── Result cache (LRU with 60-second TTL) ─────────────────────────────────────
// NOTE: the cache is only used by the scratch-mode flow. File mode never
// caches, because a saved program's output can depend on sibling files in
// its directory that change without the source file itself changing.
const CACHE_MAX_SIZE = 50;      // Maximum 50 cached results
const CACHE_TTL_MS   = 60_000;  // 60-second time-to-live

const resultCache = new Map();  // LRU cache: insertion order = access order

// ── Module-level regex cache ──────────────────────────────────────────────────
const regexCache = new Map();

// ── Core spawn helper ─────────────────────────────────────────────────────────

/**
 * Spawn a child process and resolve with { stdout, stderr, code }.
 * Rejects with { type: 'TIMEOUT', message } when the process is killed.
 *
 * @param {string}   cmd
 * @param {string[]} args
 * @param {{ cwd: string, timeoutMs: number, stdinData?: string }} opts
 */
function spawnAsync(cmd, args, opts) {
  return new Promise((resolve, reject) => {
    const { cwd, timeoutMs, stdinData = '' } = opts;

    const child = spawn(cmd, args, {
      cwd,
      shell: false,               // Never use shell — prevents injection
      env  : { PATH: process.env.PATH }, // Minimal environment
    });

    let stdout      = '';
    let stderr      = '';
    let outputBytes = 0;
    let timedOut    = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    if (stdinData) child.stdin.write(stdinData);
    child.stdin.end();

    child.stdout.on('data', (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes <= MAX_OUTPUT_BYTES) {
        stdout += chunk.toString('utf8');
      } else {
        child.kill('SIGKILL'); // Output-flood guard
      }
    });

    child.stderr.on('data', (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes <= MAX_OUTPUT_BYTES) stderr += chunk.toString('utf8');
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        console.warn(`[Execution] Process ${child.pid} timed out (${timeoutMs}ms)`);
        return reject({
          type   : 'TIMEOUT',
          message: 'Execution timed out after 5 seconds. Your program may contain an infinite loop.',
        });
      }
      resolve({ stdout, stderr, code: code ?? 1 });
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

// ── Result cache helpers ──────────────────────────────────────────────────────

/**
 * Generate SHA-256 cache key from language + sourceCode + stdin.
 */
function getCacheKey(language, sourceCode, stdin, strictWarnings) {
  const hash = crypto.createHash('sha256');
  hash.update(language);
  hash.update(sourceCode);
  hash.update(stdin);
  hash.update(String(strictWarnings));
  return hash.digest('hex');
}

/**
 * Retrieve cached result if available and not expired.
 * Updates LRU position on cache hit (moves to the end of Map).
 */
function getCachedResult(key) {
  const entry = resultCache.get(key);
  if (!entry) return null;

  // Check TTL expiration
  if (Date.now() - entry.timestamp > CACHE_TTL_MS) {
    resultCache.delete(key);
    return null;
  }

  // LRU: Move to end (most recently used)
  resultCache.delete(key);
  resultCache.set(key, entry);

  return entry.result;
}

/**
 * Store result in cache with LRU eviction.
 * Evicts the oldest (first) entry when cache reaches capacity.
 */
function setCachedResult(key, result) {
  // Evict LRU entry if at capacity
  if (resultCache.size >= CACHE_MAX_SIZE) {
    const oldestKey = resultCache.keys().next().value;
    resultCache.delete(oldestKey);
  }

  resultCache.set(key, {
    result,
    timestamp: Date.now(),
  });
}

// ── Path sanitizer ────────────────────────────────────────────────────────────

/**
 * Strip filesystem path prefixes from compiler/runtime messages so users see
 * clean paths like `program.c:4: error: ...` (scratch mode) or
 * `src/Main.java:4: error: ...` (file mode) instead of absolute paths.
 *
 * Caches the compiled RegExp for performance; evicts after use.
 *
 * @param {string} text
 * @param {string|string[]} dirs  one or more directory prefixes to strip
 */
function sanitizePaths(text, dirs) {
  const list = Array.isArray(dirs) ? dirs : [dirs];
  let result = text;

  for (const dir of list) {
    if (!dir) continue;

    let regex = regexCache.get(dir);
    if (!regex) {
      const escaped = dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      regex = new RegExp(escaped + path.sep + '?', 'g');
      regexCache.set(dir, regex);
    }
    result = result.replace(regex, '');
    // Evict after use since tempDirs are UUID-based and never reused
    regexCache.delete(dir);
  }

  return result.trim();
}

// ── Java-specific helper ──────────────────────────────────────────────────────

/**
 * Extract the entry-point class name from Java source.
 * Strategy (priority order):
 *   1. `public class Foo`  — required filename match in Java
 *   2. Any class containing `public static void main`
 *   3. First `class Foo` found
 * Returns null when no class at all is found.
 */
function extractClassName(source) {
  const publicMatch = source.match(/public\s+class\s+([A-Za-z_$][A-Za-z\d_$]*)/);
  if (publicMatch) return publicMatch[1];

  const mainBlock = source.match(
    /class\s+([A-Za-z_$][A-Za-z\d_$]*)[\s\S]*?public\s+static\s+void\s+main/
  );
  if (mainBlock) return mainBlock[1];

  const anyClass = source.match(/\bclass\s+([A-Za-z_$][A-Za-z\d_$]*)/);
  if (anyClass) return anyClass[1];

  return null;
}

/**
 * Detect the language of a file from its extension.
 *
 * @param {string} filePath
 * @returns {string|null} one of SUPPORTED_LANGUAGES, or null when unknown
 */
function detectLanguage(filePath) {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  return LANGUAGE_BY_EXT[ext] || null;
}

// ── Language runners ──────────────────────────────────────────────────────────
// Every runner receives the same context object so the six languages share a
// single, uniform pipeline:
//
//   sourceFile      absolute path of the source file (already on disk)
//   workDir         cwd for the child processes
//   outDir          directory that receives compile artifacts
//   className       Java entry-point class (null for other languages)
//   stdin           data piped to the program's stdin
//   strictWarnings  C / C++ only — adds -Wall to the compiler flags
//   sourcePath      javac -sourcepath (file mode only — lets Java pick up
//                   sibling classes from the same directory)

async function runJava(ctx) {
  const { sourceFile, workDir, outDir, className, stdin, sourcePath } = ctx;

  // ── Compile ────────────────────────────────────────────────────────────────
  const javacArgs = [
    '-J-XX:TieredStopAtLevel=1',
    '-J-Xshare:on',
  ];
  if (sourcePath) javacArgs.push('-sourcepath', sourcePath);
  javacArgs.push('-d', outDir, sourceFile);

  let compileResult;
  try {
    compileResult = await spawnAsync('javac', javacArgs, {
      cwd      : workDir,
      timeoutMs: COMPILE_TIMEOUT_MS,
    });
  } catch (err) {
    if (err.type === 'TIMEOUT') {
      return { success: false, output: '', error: 'Compilation timed out.', stage: 'timeout' };
    }
    throw err;
  }

  if (compileResult.code !== 0 || compileResult.stderr) {
    return {
      success: false,
      output : '',
      error  : sanitizePaths(compileResult.stderr, [outDir, workDir]),
      stage  : 'compilation',
    };
  }

  // ── Execute ────────────────────────────────────────────────────────────────
  let runResult;
  try {
    runResult = await spawnAsync(
      'java',
      [
        '-cp', outDir,
        '-Xmx256m',
        '-Xss512k',
        '-XX:TieredStopAtLevel=1',
        '-XX:+UseSerialGC',
        '-Xshare:on',
        '-XX:CICompilerCount=2',
        className
      ],
      { cwd: workDir, timeoutMs: RUN_TIMEOUT_MS, stdinData: stdin }
    );
  } catch (err) {
    if (err.type === 'TIMEOUT') {
      return { success: false, output: '', error: err.message, stage: 'timeout' };
    }
    throw err;
  }

  return {
    success: runResult.code === 0,
    output : runResult.stdout,
    error  : sanitizePaths(runResult.stderr, [outDir, workDir]),
    stage  : 'execution',
  };
}

async function runPython(ctx) {
  const { sourceFile, workDir, stdin } = ctx;

  // Python is interpreted — no separate compile phase.
  // Syntax errors surface as non-zero exit + stderr during execution.
  let result;
  try {
    result = await spawnAsync('python3', [sourceFile], {
      cwd      : workDir,
      timeoutMs: RUN_TIMEOUT_MS,
      stdinData: stdin,
    });
  } catch (err) {
    if (err.type === 'TIMEOUT') {
      return { success: false, output: '', error: err.message, stage: 'timeout' };
    }
    throw err;
  }

  return {
    success: result.code === 0,
    output : result.stdout,
    error  : sanitizePaths(result.stderr, [workDir]),
    stage  : 'execution',
  };
}

async function runJavaScript(ctx) {
  const { sourceFile, workDir, stdin } = ctx;

  // JavaScript is interpreted by Node — syntax errors surface at execution time.
  let result;
  try {
    result = await spawnAsync('node', [sourceFile], {
      cwd      : workDir,
      timeoutMs: RUN_TIMEOUT_MS,
      stdinData: stdin,
    });
  } catch (err) {
    if (err.type === 'TIMEOUT') {
      return { success: false, output: '', error: err.message, stage: 'timeout' };
    }
    throw err;
  }

  return {
    success: result.code === 0,
    output : result.stdout,
    error  : sanitizePaths(result.stderr, [workDir]),
    stage  : 'execution',
  };
}

async function runTypeScript(ctx) {
  const { sourceFile, workDir, outDir, stdin } = ctx;

  // ── Compile with tsc ───────────────────────────────────────────────────────
  // --strict         : enables all strict type-checks (noImplicitAny etc.)
  // --noEmit false   : force JS emission even if a tsconfig sets noEmit:true
  // --target ES2020  : modern JS output compatible with Node 20
  // --module commonjs: Node.js CommonJS module format
  // --outDir outDir  : JS output goes to the artifact directory, never next to
  //                    the user's source file
  let compileResult;
  try {
    compileResult = await spawnAsync(
      'tsc',
      [
        '--strict',
        '--target', 'ES2020',
        '--module', 'Node16',
        '--moduleResolution', 'Node16',
        '--outDir', outDir,
        sourceFile,
      ],
      { cwd: workDir, timeoutMs: COMPILE_TIMEOUT_MS }
    );
  } catch (err) {
    if (err.type === 'TIMEOUT') {
      return { success: false, output: '', error: 'Compilation timed out.', stage: 'timeout' };
    }
    throw err;
  }

  if (compileResult.code !== 0) {
    // tsc emits diagnostics to stdout; combine both streams to be safe.
    const rawErr = (compileResult.stdout + compileResult.stderr).trim();
    return {
      success: false,
      output : '',
      error  : sanitizePaths(rawErr, [outDir, workDir]),
      stage  : 'compilation',
    };
  }

  // ── Execute compiled JS ────────────────────────────────────────────────────
  // tsc names the emitted file after the source file's base name.
  const outputJs = path.join(outDir, path.basename(sourceFile).replace(/\.ts$/, '') + '.js');
  let runResult;
  try {
    runResult = await spawnAsync('node', [outputJs], {
      cwd      : workDir,
      timeoutMs: RUN_TIMEOUT_MS,
      stdinData: stdin,
    });
  } catch (err) {
    if (err.type === 'TIMEOUT') {
      return { success: false, output: '', error: err.message, stage: 'timeout' };
    }
    throw err;
  }

  return {
    success: runResult.code === 0,
    output : runResult.stdout,
    error  : sanitizePaths(runResult.stderr, [outDir, workDir]),
    stage  : 'execution',
  };
}

/**
 * Factory that creates a runner for compile-then-execute languages (C, C++).
 *
 * @param {{ compiler: string, extraFlags?: string[] }} options
 * @returns {(ctx: Object) => Promise}
 */
function makeCompiledRunner({ compiler, extraFlags = [] }) {
  return async function runCompiled(ctx) {
    const { sourceFile, workDir, outDir, stdin, strictWarnings = false } = ctx;

    const outputBin = path.join(outDir, 'program');

    // When showWarnings is requested, append -Wall so the compiler surfaces
    // all common warnings. -Werror is intentionally NOT added — warnings do
    // not block execution; they are forwarded to the user alongside the output.
    const compileFlags = strictWarnings
      ? [...extraFlags, '-Wall']
      : [...extraFlags, '-w'];

    // ── Compile ──────────────────────────────────────────────────────────────
    let compileResult;
    try {
      compileResult = await spawnAsync(
        compiler,
        [sourceFile, '-o', outputBin, '-I', workDir, ...compileFlags],
        { cwd: workDir, timeoutMs: COMPILE_TIMEOUT_MS }
      );
    } catch (err) {
      if (err.type === 'TIMEOUT') {
        return { success: false, output: '', error: 'Compilation timed out.', stage: 'timeout' };
      }
      throw err;
    }

    // Only treat non-zero exit as a compile error (stderr may contain warnings)
    if (compileResult.code !== 0) {
      return {
        success: false,
        output : '',
        error  : sanitizePaths(compileResult.stderr, [outDir, workDir]),
        stage  : 'compilation',
      };
    }

    // Capture any warnings emitted during successful compilation so they are
    // shown to the user alongside the program's output.
    const compileWarnings = compileResult.stderr.trim()
      ? sanitizePaths(compileResult.stderr, [outDir, workDir])
      : '';

    // ── Execute ──────────────────────────────────────────────────────────────
    let runResult;
    try {
      runResult = await spawnAsync(outputBin, [], {
        cwd      : workDir,
        timeoutMs: RUN_TIMEOUT_MS,
        stdinData: stdin,
      });
    } catch (err) {
      if (err.type === 'TIMEOUT') {
        return { success: false, output: '', error: err.message, stage: 'timeout' };
      }
      throw err;
    }

    const runtimeErr    = sanitizePaths(runResult.stderr, [outDir, workDir]);
    const combinedError = [compileWarnings, runtimeErr].filter(Boolean).join('\n');

    return {
      success: runResult.code === 0,
      output : runResult.stdout,
      error  : combinedError,
      stage  : 'execution',
    };
  };
}

// Pre-built runners for C and C++
const runC   = makeCompiledRunner({ compiler: 'gcc', extraFlags: ['-lm'] });
const runCpp = makeCompiledRunner({ compiler: 'g++' });

// ── The shared pipeline ───────────────────────────────────────────────────────

/**
 * Compile (if applicable) and run one source file.
 *
 * @param {object} ctx
 * @returns {Promise<{ success, output, error, stage }>}
 */
async function runPipeline(ctx) {
  switch (ctx.language) {
    case 'java'      : return runJava(ctx);
    case 'python'    : return runPython(ctx);
    case 'javascript': return runJavaScript(ctx);
    case 'typescript': return runTypeScript(ctx);
    case 'c'         : return runC(ctx);
    case 'cpp'       : return runCpp(ctx);
    default:
      return {
        success: false,
        output : '',
        error  : `Unsupported language: "${ctx.language}". Supported: ${SUPPORTED_LANGUAGES.join(', ')}.`,
        stage  : 'validation',
      };
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Compile (if applicable) and run source code for the given language.
 *
 * Scratch mode: the source is written into a throw-away temp directory and
 * deleted afterwards — nothing persists on disk.
 *
 * @param {string} sourceCode
 * @param {string} [stdin='']        - Data piped to the program's stdin.
 * @param {string} [language='java'] - One of SUPPORTED_LANGUAGES.
 * @param {{ strictWarnings?: boolean, fileName?: string }} [options={}]
 *   strictWarnings: when true AND language is 'c' or 'cpp', appends
 *   -Wall to the compiler flags so warnings are surfaced to the user.
 *   The binary is still built and run; warning text is forwarded in the
 *   result error field. Ignored for all other languages.
 *
 * @returns {Promise<{
 *   success : boolean,
 *   output  : string,
 *   error   : string,
 *   stage   : 'validation' | 'compilation' | 'execution' | 'timeout',
 *   _tempDir: string
 * }>}
 */
async function compileAndRun(sourceCode, stdin = '', language = 'java', options = {}) {
  const { strictWarnings = false } = options;

  // ── 1. Validation ──────────────────────────────────────────────────────────
  if (!sourceCode || typeof sourceCode !== 'string') {
    // Cannot cache null/invalid keys easily, so just return
    return { success: false, output: '', error: 'No source code provided.', stage: 'validation', _tempDir: null };
  }

  const trimmed = sourceCode.trim();
  if (trimmed.length === 0) {
    // Can calculate hash of empty string if we wanted, but let's just fail fast
    return { success: false, output: '', error: 'Source code is empty.', stage: 'validation', _tempDir: null };
  }

  // ── 2. Check cache ─────────────────────────────────────────────────────────
  const cacheKey = getCacheKey(language, trimmed, stdin, strictWarnings);
  const cached = getCachedResult(cacheKey);
  if (cached) {
    console.log(`[Cache] HIT for ${language} (Key: ${cacheKey.substring(0, 8)}...)`);
    // Cache hit — return instantly without spawning any process
    return { ...cached, _tempDir: null };
  }
  console.log(`[Cache] MISS for ${language} - Compiling...`);

  // ── 3. Java-specific: Determine filename/class name ────────────────────────
  let className = null;
  let sourceFileName;

  if (language === 'java') {
    // Priority 1: User-provided filename (if any)
    if (options.fileName && options.fileName.trim()) {
      let name = options.fileName.trim();
      // "Input includes '.java' extension already → strip it"
      if (name.endsWith('.java')) {
        name = name.slice(0, -5);
      }

      // "Input contains spaces or special characters → sanitize or reject"
      if (!/^[A-Za-z_$][A-Za-z\d_$]*$/.test(name)) {
        const result = {
          success: false,
          output : '',
          error  : 'Invalid Class Name. usage: letters, numbers, _, $',
          stage  : 'validation',
        };
        setCachedResult(cacheKey, result);
        return { ...result, _tempDir: null };
      }
      className = name;
    }
    // Priority 2: Attempt auto-detection
    else {
      className = extractClassName(trimmed);
    }

    // "Empty or blank input → fall back to 'Main.java'"
    if (!className) {
      className = 'Main';
    }

    sourceFileName = `${className}.java`;
  } else {
    sourceFileName = {
      python    : 'program.py',
      javascript: 'program.js',
      typescript: 'program.ts',
      c         : 'program.c',
      cpp       : 'program.cpp',
    }[language];
  }

  // ── 4. Isolated temp directory ─────────────────────────────────────────────
  const tempDir = path.join(TEMP_ROOT, `compiler_${language}_${uuidv4()}`);
  await fs.promises.mkdir(tempDir, { recursive: true });

  try {
    const sourceFile = path.join(tempDir, sourceFileName);
    await fs.promises.writeFile(sourceFile, trimmed, 'utf8');

    const result = await runPipeline({
      language,
      sourceFile,
      workDir       : tempDir,   // scratch mode: source and artifacts together
      outDir        : tempDir,
      className,
      stdin,
      strictWarnings,
      sourcePath    : null,      // scratch mode has no sibling sources
    });

    // Cache the result (without _tempDir)
    setCachedResult(cacheKey, result);

    // Attach tempDir for cleanup by caller
    return { ...result, _tempDir: tempDir };
  } catch (err) {
    // On unexpected errors, clean up immediately (don't cache these)
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

// ── Core-dump cleanup ────────────────────────────────────────────────────────
// The kernel writes a core dump into the *current working directory* of a
// crashing process. In file mode the child runs with cwd = the directory the
// source file lives in — which is the user's workspace — so a segfaulting
// program drops `core.<pid>` right into the user's files.
//
// The container is also configured with `ulimits.core = 0` (see
// docker-compose.yml), which stops the dumps at the source. This sweep is the
// safety net for deployments that don't use that compose file (and for the
// dumps that already exist).

/** Kernel core-dump naming: `core`, `core.<pid>`, `core.<pid>.<tid>`. */
const CORE_DUMP_RE = /^core(\.\d+)*$/;

/**
 * Remove core dumps the user's program left behind in `dir`.
 *
 * Only files that match the kernel's core-dump naming *and* were touched
 * during this run are removed — a user's own file called "core" (with an
 * older mtime) is left alone.
 *
 * @param {string} dir       directory to sweep
 * @param {number} sinceMs   timestamp (ms) the run started at
 * @returns {Promise<number>} how many files were removed
 */
async function cleanupCoreDumps(dir, sinceMs) {
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (_) {
    return 0;
  }

  // One second of slack — file mtimes are coarse on some filesystems.
  const threshold = sinceMs - 1000;

  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !CORE_DUMP_RE.test(entry.name)) continue;

    const abs = path.join(dir, entry.name);
    try {
      const stat = await fs.promises.stat(abs);
      if (stat.mtimeMs < threshold) continue;   // not from this run
      await fs.promises.rm(abs, { force: true });
      removed += 1;
    } catch (_) {
      /* Raced with another sweep — nothing to do. */
    }
  }

  return removed;
}

/**
 * Compile and run a file that already exists on disk (file mode).
 *
 * The file is compiled *in place*: the working directory is the directory the
 * file lives in, so the program can import / include neighbouring sources.
 * Compile artifacts are still written to a throw-away temp directory, so the
 * user's workspace stays free of .class files and binaries.
 *
 * @param {string} absPath            absolute path of the source file
 * @param {{ stdin?: string, strictWarnings?: boolean }} [options={}]
 * @returns {Promise<{
 *   success : boolean,
 *   output  : string,
 *   error   : string,
 *   stage   : 'validation' | 'compilation' | 'execution' | 'timeout',
 *   _tempDir: string
 * }>}
 */
async function compileAndRunFile(absPath, options = {}) {
  const { stdin = '', strictWarnings = false } = options;

  // Remember when the run starts — core dumps are only swept if they were
  // produced by *this* run (see cleanupCoreDumps).
  const runStartedAt = Date.now();

  // ── 1. Read the file ───────────────────────────────────────────────────────
  let source;
  try {
    source = await fs.promises.readFile(absPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { success: false, output: '', error: 'File not found.', stage: 'validation', _tempDir: null };
    }
    return { success: false, output: '', error: 'Could not read the file.', stage: 'validation', _tempDir: null };
  }

  if (!source.trim()) {
    return { success: false, output: '', error: 'Source code is empty.', stage: 'validation', _tempDir: null };
  }

  // ── 2. Determine the language from the file extension ──────────────────────
  const language = detectLanguage(absPath);
  if (!language) {
    return {
      success: false,
      output : '',
      error  : `Unsupported file type "${path.extname(absPath) || 'unknown'}". Supported: ${SUPPORTED_LANGUAGES.join(', ')}.`,
      stage  : 'validation',
      _tempDir: null,
    };
  }

  // ── 3. Java entry-point class ──────────────────────────────────────────────
  // Java requires the public class name to match the file name. Prefer the
  // class declared in the source, fall back to the file's base name.
  let className = null;
  if (language === 'java') {
    className = extractClassName(source)
      || path.basename(absPath, '.java');
    if (!/^[A-Za-z_$][A-Za-z\d_$]*$/.test(className)) {
      return {
        success: false,
        output : '',
        error  : 'Invalid Class Name. usage: letters, numbers, _, $',
        stage  : 'validation',
        _tempDir: null,
      };
    }
  }

  // ── 4. Artifact directory ──────────────────────────────────────────────────
  const workDir = path.dirname(absPath);
  const tempDir = path.join(TEMP_ROOT, `compiler_${language}_${uuidv4()}`);
  await fs.promises.mkdir(tempDir, { recursive: true });

  try {
    const result = await runPipeline({
      language,
      sourceFile    : absPath,
      workDir,
      outDir        : tempDir,
      className,
      stdin,
      strictWarnings,
      sourcePath    : language === 'java' ? workDir : null,
    });

    // A crashing program leaves a core dump in the working directory —
    // in file mode that *is* the user's workspace. Sweep it away.
    await cleanupCoreDumps(workDir, runStartedAt);

    // File mode is never cached — sibling files may change the output.
    return { ...result, _tempDir: tempDir };
  } catch (err) {
    await cleanupCoreDumps(workDir, runStartedAt);
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

module.exports = {
  compileAndRun,
  compileAndRunFile,
  extractClassName,
  detectLanguage,
  SUPPORTED_LANGUAGES,
};
