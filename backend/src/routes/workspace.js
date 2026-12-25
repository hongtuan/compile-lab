'use strict';

/**
 * routes/workspace.js — REST API for the persistent user-file workspace.
 *
 * Mounted at /api/workspace. Every path in the request body / query string is
 * workspace-relative; absolute paths and `..` segments are rejected by the
 * security gates in ../workspace.js.
 *
 *   GET    /tree?path=dir       list the children of a directory
 *   GET    /file?path=file      read a text file
 *   PUT    /file                create / overwrite a file  { path, content }
 *   POST   /dir                 create a directory         { path }
 *   POST   /move                rename / move an entry      { from, to }
 *   DELETE /entry?path=&recursive=  delete a file or directory
 *   GET    /download?path=file   download a file
 *   POST   /upload              upload a file               { path, name, contentBase64 }
 */

const express       = require('express');
const rateLimit     = require('express-rate-limit');
const ws            = require('../workspace');

const router = express.Router();

// ─── Rate limiter ─────────────────────────────────────────────────────────────
// File operations are cheap but touch the disk, so they get their own,
// more generous budget — independent of the compile limiter.
const workspaceLimiter = rateLimit({
  windowMs      : 60 * 1000,
  max           : 120,
  standardHeaders: true,
  legacyHeaders : false,
  skip          : () => process.env.NODE_ENV === 'test',
  message       : {
    success: false,
    error  : 'Too many requests. Please wait a moment before trying again.',
  },
});

/** Translate a thrown error into a JSON response. */
function fail(res, err) {
  if (err instanceof ws.WorkspaceError) {
    return res.status(err.statusCode).json({ success: false, error: err.message });
  }
  console.error('[/api/workspace] Unexpected error:', err);
  return res.status(500).json({ success: false, error: 'Internal server error.' });
}

/** Wrap an async handler so rejected promises reach the error middleware. */
function handle(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

// ─── GET /tree ────────────────────────────────────────────────────────────────
router.get('/tree', workspaceLimiter, handle(async (req, res) => {
  try {
    const result = await ws.listDir(req.query.path || '');
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    fail(res, err);
  }
}));

// ─── GET /file ────────────────────────────────────────────────────────────────
router.get('/file', workspaceLimiter, handle(async (req, res) => {
  try {
    const result = await ws.readFile(req.query.path || '');
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    fail(res, err);
  }
}));

// ─── PUT /file ────────────────────────────────────────────────────────────────
router.put('/file', workspaceLimiter, handle(async (req, res) => {
  try {
    const { path: filePath, content } = req.body || {};
    if (typeof filePath !== 'string' || !filePath.trim()) {
      return res.status(400).json({ success: false, error: '`path` is required.' });
    }
    if (typeof content !== 'string') {
      return res.status(400).json({ success: false, error: '`content` must be a string.' });
    }
    const result = await ws.writeFile(filePath, content);
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    fail(res, err);
  }
}));

// ─── POST /dir ────────────────────────────────────────────────────────────────
router.post('/dir', workspaceLimiter, handle(async (req, res) => {
  try {
    const { path: dirPath } = req.body || {};
    if (typeof dirPath !== 'string' || !dirPath.trim()) {
      return res.status(400).json({ success: false, error: '`path` is required.' });
    }
    const result = await ws.makeDirectory(dirPath);
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    fail(res, err);
  }
}));

// ─── POST /move ───────────────────────────────────────────────────────────────
router.post('/move', workspaceLimiter, handle(async (req, res) => {
  try {
    const { from, to } = req.body || {};
    if (typeof from !== 'string' || !from.trim()) {
      return res.status(400).json({ success: false, error: '`from` is required.' });
    }
    if (typeof to !== 'string' || !to.trim()) {
      return res.status(400).json({ success: false, error: '`to` is required.' });
    }
    const result = await ws.moveEntry(from, to);
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    fail(res, err);
  }
}));

// ─── DELETE /entry ────────────────────────────────────────────────────────────
router.delete('/entry', workspaceLimiter, handle(async (req, res) => {
  try {
    const target = req.query.path || '';
    if (!target.trim()) {
      return res.status(400).json({ success: false, error: '`path` is required.' });
    }
    const recursive = req.query.recursive === 'true' || req.query.recursive === '1';
    const result = await ws.removeEntry(target, { recursive });
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    fail(res, err);
  }
}));

// ─── GET /download ────────────────────────────────────────────────────────────
router.get('/download', workspaceLimiter, handle(async (req, res) => {
  try {
    const target = req.query.path || '';
    if (!target.trim()) {
      return res.status(400).json({ success: false, error: '`path` is required.' });
    }
    const { name, buffer } = await ws.readFileRaw(target);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/"/g, '')}"`);
    res.status(200).send(buffer);
  } catch (err) {
    fail(res, err);
  }
}));

// ─── POST /upload ─────────────────────────────────────────────────────────────
router.post('/upload', workspaceLimiter, handle(async (req, res) => {
  try {
    const { path: dirPath = '', name, contentBase64 } = req.body || {};
    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ success: false, error: '`name` is required.' });
    }
    if (typeof contentBase64 !== 'string') {
      return res.status(400).json({ success: false, error: '`contentBase64` is required.' });
    }

    let buffer;
    try {
      buffer = Buffer.from(contentBase64, 'base64');
    } catch {
      return res.status(400).json({ success: false, error: '`contentBase64` is not valid base64.' });
    }

    const result = await ws.storeUpload(dirPath, name, buffer);
    res.status(200).json({ success: true, ...result });
  } catch (err) {
    fail(res, err);
  }
}));

module.exports = router;
