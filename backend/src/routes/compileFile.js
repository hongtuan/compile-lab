'use strict';

/**
 * routes/compileFile.js — compile & run a file saved in the workspace.
 *
 * Mounted at /api/compile-file.
 *
 *   POST /api/compile-file
 *     body: { path: 'src/Main.java', stdin?: string, strictWarnings?: boolean }
 *
 * The file is compiled *in place*: the working directory is the directory the
 * file lives in, so the program can import / include its neighbours
 * (Java helper classes, C headers, Python modules). Compile artifacts are
 * written to a throw-away temp directory and removed afterwards, so the
 * workspace never collects .class files or binaries.
 *
 * The language is derived from the file extension — the client cannot ask for
 * a different one.
 */

const express       = require('express');
const fs            = require('fs');
const rateLimit     = require('express-rate-limit');
const ws            = require('../workspace');
const { compileAndRunFile, detectLanguage } = require('../compiler');

const router = express.Router();

// Same budget as the scratch-mode compile route.
const compileFileLimiter = rateLimit({
  windowMs       : 60 * 1000,
  max            : 15,
  standardHeaders: true,
  legacyHeaders  : false,
  skip           : () => process.env.NODE_ENV === 'test',
  message        : {
    success: false,
    error  : 'Too many requests. Please wait a moment before trying again.',
  },
});

router.post('/', compileFileLimiter, async (req, res) => {
  const {
    path            = '',
    stdin           = '',
    strictWarnings  = false,
  } = req.body || {};

  // ── Validation ─────────────────────────────────────────────────────────────
  if (typeof path !== 'string' || !path.trim()) {
    return res.status(400).json({
      success: false,
      output : '',
      error  : '`path` is required.',
      stage  : 'validation',
    });
  }

  if (typeof stdin !== 'string') {
    return res.status(400).json({
      success: false,
      output : '',
      error  : '`stdin` must be a string.',
      stage  : 'validation',
    });
  }

  if (stdin.length > 4_000) {
    return res.status(413).json({
      success: false,
      output : '',
      error  : 'stdin input exceeds the 4 KB limit.',
      stage  : 'validation',
    });
  }

  // ── Resolve the path inside the workspace (security gates) ────────────────
  let absPath;
  try {
    const resolved = ws.resolveSafe(path);
    const stat = await ws.statEntry(resolved.rel);
    if (stat.type !== 'file') {
      return res.status(400).json({
        success: false,
        output : '',
        error  : 'Only files can be run.',
        stage  : 'validation',
      });
    }
    absPath = resolved.abs;
  } catch (err) {
    if (err instanceof ws.WorkspaceError) {
      return res.status(err.statusCode).json({
        success: false,
        output : '',
        error  : err.message,
        stage  : 'validation',
      });
    }
    console.error('[/api/compile-file] Path resolution failed:', err);
    return res.status(500).json({
      success: false,
      output : '',
      error  : 'Internal server error.',
      stage  : 'internal',
    });
  }

  const language = detectLanguage(absPath);
  if (!language) {
    return res.status(400).json({
      success: false,
      output : '',
      error  : `Unsupported file type. Supported languages: java, python, c, cpp, javascript, typescript.`,
      stage  : 'validation',
    });
  }

  // ── Compile & run ──────────────────────────────────────────────────────────
  const startTime = Date.now();

  try {
    const result        = await compileAndRunFile(absPath, {
      stdin: stdin,
      strictWarnings: !!strictWarnings,
    });
    const executionTime = Date.now() - startTime;
    console.log(`[${req.ip}] file:${path} (${language}) - ${executionTime}ms - Success: ${result.success}`);

    const { _tempDir, ...publicResult } = result;

    res.status(200).json({ ...publicResult, executionTime, language });

    if (_tempDir) {
      fs.promises.rm(_tempDir, { recursive: true, force: true })
        .catch((err) => console.error('[cleanup] Failed to remove temp directory:', err));
    }
  } catch (err) {
    console.error('[/api/compile-file] Unexpected error:', err);
    return res.status(500).json({
      success: false,
      output : '',
      error  : 'An internal server error occurred. Please try again.',
      stage  : 'internal',
    });
  }
});

module.exports = router;
