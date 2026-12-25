'use strict';

/**
 * workspace.js — file-tree panel for the persistent user workspace.
 *
 * The tree talks to the /api/workspace REST API:
 *
 *   GET    /tree?path=dir       list the children of a directory
 *   GET    /file?path=file      read a text file
 *   PUT    /file                create / overwrite a file
 *   POST   /dir                 create a directory
 *   POST   /move                rename / move an entry
 *   DELETE /entry?path=         delete a file or directory
 *   GET    /download?path=      download a file
 *   POST   /upload              upload a file (base64)
 *
 * Directories are loaded lazily: only the children of an expanded directory
 * are fetched, so a large workspace stays fast.
 *
 * All file names coming from the server are inserted with `textContent` —
 * never with innerHTML — so a hostile file name cannot inject markup.
 */

const Workspace = (function () {
  const API_BASE = '/api/workspace';

  // ── State ──────────────────────────────────────────────────────────────────
  const state = {
    expanded   : new Set(),   // expanded directory paths ('' = the workspace root)
    children   : new Map(),   // directory path → entries[]
    selected   : '',          // directory used as the target for "new file / new dir"
    onOpenFile : null,        // callback(path, entry)
    onStatus   : null,        // callback(message, isError)
    onRenamed  : null,        // callback(fromPath, toPath)
    onDeleted  : null,        // callback(path)
  };

  // ── DOM references (resolved lazily — the panel may not exist yet) ─────────
  const $tree    = () => document.getElementById('file-tree');
  const $status  = () => document.getElementById('workspace-status');

  // ── HTTP client ────────────────────────────────────────────────────────────

  /**
   * Perform an API call and unwrap the JSON body.
   * @throws {Error} with the server-provided message on failure.
   */
  async function api(path, options = {}) {
    const res = await fetch(API_BASE + path, options);
    let body = null;
    try { body = await res.json(); } catch (_) { /* non-JSON response */ }

    if (!res.ok) {
      throw new Error((body && body.error) || `Request failed (HTTP ${res.status})`);
    }
    return body;
  }

  const jsonHeaders = { 'Content-Type': 'application/json' };

  const apiClient = {
    tree     : (dir)       => api(`/tree?path=${encodeURIComponent(dir)}`),
    file     : (filePath)  => api(`/file?path=${encodeURIComponent(filePath)}`),
    save     : (filePath, content) =>
      api('/file', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ path: filePath, content }) }),
    mkdir    : (dir)       => api('/dir', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ path: dir }) }),
    move     : (from, to)  => api('/move', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ from, to }) }),
    remove   : (target, recursive) =>
      api(`/entry?path=${encodeURIComponent(target)}&recursive=${recursive ? 'true' : 'false'}`, { method: 'DELETE' }),
    upload   : (dir, name, contentBase64) =>
      api('/upload', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ path: dir, name, contentBase64 }) }),
    downloadUrl: (filePath) => `${API_BASE}/download?path=${encodeURIComponent(filePath)}`,
  };

  // ── Status line ────────────────────────────────────────────────────────────

  function setStatus(message, isError = false) {
    const el = $status();
    if (!el) return;
    el.textContent = message;
    el.classList.toggle('error', isError);
    clearTimeout(setStatus._timer);
    if (message) {
      setStatus._timer = setTimeout(() => {
        el.textContent = '';
        el.classList.remove('error');
      }, 4000);
    }
    if (state.onStatus) state.onStatus(message, isError);
  }

  // ── Modal dialog (create / rename) ─────────────────────────────────────────

  /**
   * Show the modal and resolve with the entered value (or null when cancelled).
   *
   * @param {{ title: string, value?: string, hint?: string, okText?: string }} opts
   * @returns {Promise<string|null>}
   */
  function promptModal(opts) {
    const backdrop = document.getElementById('ws-modal');
    const titleEl  = document.getElementById('ws-modal-title');
    const inputEl  = document.getElementById('ws-modal-input');
    const hintEl   = document.getElementById('ws-modal-hint');
    const okBtn    = document.getElementById('ws-modal-ok');
    const cancelBtn= document.getElementById('ws-modal-cancel');

    if (!backdrop) return Promise.resolve(null);

    titleEl.textContent = opts.title || '';
    hintEl.textContent  = opts.hint || '';
    hintEl.style.display = opts.hint ? 'block' : 'none';
    okBtn.textContent = opts.okText || 'OK';

    return new Promise((resolve) => {
      let settled = false;

      const finish = (value) => {
        if (settled) return;
        settled = true;
        backdrop.hidden = true;
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        backdrop.removeEventListener('click', onBackdrop);
        inputEl.removeEventListener('keydown', onKeydown);
        resolve(value);
      };

      const onOk = () => {
        const value = inputEl.value.trim();
        if (!value) { inputEl.focus(); return; }
        finish(value);
      };
      const onCancel = () => finish(null);
      const onBackdrop = (e) => { if (e.target === backdrop) onCancel(); };
      const onKeydown = (e) => {
        // ⚠️ An IME (拼音 / 候选词) uses Enter to **confirm the candidate
        //    word**. While a composition is in progress the input still holds
        //    the *old* text — committing here would submit a stale value and
        //    silently rename the file to the wrong name. So: ignore Enter
        //    while composing, let the composition finish first.
        if (e.isComposing || e.keyCode === 229) return;

        if (e.key === 'Enter') { e.preventDefault(); onOk(); }
        else if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      };

      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
      backdrop.addEventListener('click', onBackdrop);
      inputEl.addEventListener('keydown', onKeydown);

      inputEl.value = opts.value || '';
      backdrop.hidden = false;
      inputEl.focus();
      inputEl.select();
    });
  }

  // ── Context menu ───────────────────────────────────────────────────────────

  /**
   * Show the context menu for an entry.
   *
   * @param {MouseEvent} event
   * @param {{ path: string, name: string, type: 'dir'|'file' }} entry
   */
  function showContextMenu(event, entry) {
    const menu = document.getElementById('ws-context-menu');
    if (!menu) return;

    menu.innerHTML = '';

    const addItem = (label, handler) => {
      const btn = document.createElement('button');
      btn.className = 'ctx__item';
      btn.textContent = label;
      btn.addEventListener('click', () => { hideContextMenu(); handler(); });
      menu.appendChild(btn);
    };

    if (entry.type === 'file') {
      addItem('Open', () => openEntry(entry));
      addItem('Download', () => downloadEntry(entry));
    } else {
      addItem('New file here', () => createFile(entry.path));
      addItem('New folder here', () => createDirectory(entry.path));
    }
    addItem('Rename / Move…', () => renameEntry(entry));
    if (entry.type === 'file') {
      addItem('Delete', () => deleteEntry(entry));
    } else {
      addItem('Delete folder', () => deleteEntry(entry));
    }

    menu.hidden = false;

    // Keep the menu inside the viewport.
    const rect = menu.getBoundingClientRect();
    const x = Math.min(event.clientX, window.innerWidth  - rect.width  - 8);
    const y = Math.min(event.clientY, window.innerHeight - rect.height - 8);
    menu.style.left = `${Math.max(4, x)}px`;
    menu.style.top  = `${Math.max(4, y)}px`;
  }

  function hideContextMenu() {
    const menu = document.getElementById('ws-context-menu');
    if (menu) menu.hidden = true;
  }

  // ── Entry actions ──────────────────────────────────────────────────────────

  function openEntry(entry) {
    if (state.onOpenFile) state.onOpenFile(entry.path, entry);
  }

  async function downloadEntry(entry) {
    const link = document.createElement('a');
    link.href = apiClient.downloadUrl(entry.path);
    link.download = entry.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  async function createFile(dirPath) {
    const name = await promptModal({
      title    : 'New file',
      hint     : `Location: ${dirPath || 'workspace root'}`,
      okText   : 'Create',
    });
    if (!name) return;

    const target = dirPath ? `${dirPath}/${name}` : name;
    try {
      await apiClient.save(target, '');
      setStatus(`Created ${target}`);
      await ensureExpanded(dirPath);
      await reloadChildren(dirPath);
      render();
      openEntry({ path: target, name, type: 'file' });
    } catch (err) {
      setStatus(err.message, true);
    }
  }

  async function createDirectory(dirPath) {
    const name = await promptModal({
      title    : 'New folder',
      hint     : `Location: ${dirPath || 'workspace root'}`,
      okText   : 'Create',
    });
    if (!name) return;

    const target = dirPath ? `${dirPath}/${name}` : name;
    try {
      await apiClient.mkdir(target);
      setStatus(`Created ${target}`);
      await ensureExpanded(dirPath);
      await reloadChildren(dirPath);
      render();
    } catch (err) {
      setStatus(err.message, true);
    }
  }

  async function renameEntry(entry) {
    const current = entry.path;

    // The input holds the FULL new path relative to the workspace root —
    // a path with "/" moves the entry into another folder.
    const newPath = await promptModal({
      title  : 'Rename / Move',
      value  : current,
      hint   : 'New path relative to the workspace root.\nInclude a folder to move the entry, e.g. src/utils/Main.java',
      okText : 'Rename',
    });
    if (!newPath) return;

    const target = newPath.replace(/^\/+/, '');
    if (!target || target === current) return;

    const oldParent = current.includes('/') ? current.slice(0, current.lastIndexOf('/')) : '';
    const newParent = target.includes('/')   ? target.slice(0, target.lastIndexOf('/'))   : '';

    try {
      await apiClient.move(current, target);
      setStatus(`Renamed to ${target}`);
      if (state.onRenamed) state.onRenamed(current, target);
      await reloadChildren(oldParent);
      if (newParent !== oldParent) await reloadChildren(newParent);
      render();
    } catch (err) {
      setStatus(err.message, true);
    }
  }

  async function deleteEntry(entry) {
    const isDir = entry.type === 'dir';
    const message = isDir
      ? `Delete the folder "${entry.name}" and everything inside it?`
      : `Delete "${entry.name}"?`;
    if (!window.confirm(message)) return;

    const parent = entry.path.includes('/')
      ? entry.path.slice(0, entry.path.lastIndexOf('/'))
      : '';

    try {
      await apiClient.remove(entry.path, isDir);
      setStatus(`Deleted ${entry.path}`);
      if (state.onDeleted) state.onDeleted(entry.path);
      await reloadChildren(parent);
      render();
    } catch (err) {
      setStatus(err.message, true);
    }
  }

  // ── Upload ─────────────────────────────────────────────────────────────────

  async function handleUpload(files) {
    const dir = state.selected;
    let uploaded = 0;

    for (const file of Array.from(files || [])) {
      if (file.size > 200 * 1024) {
        setStatus(`${file.name} is larger than 200 KB`, true);
        continue;
      }
      try {
        const base64 = await fileToBase64(file);
        await apiClient.upload(dir, file.name, base64);
        uploaded++;
      } catch (err) {
        setStatus(`${file.name}: ${err.message}`, true);
      }
    }

    if (uploaded) {
      setStatus(`Uploaded ${uploaded} file${uploaded > 1 ? 's' : ''}`);
      await ensureExpanded(dir);
      await reloadChildren(dir);
      render();
    }
  }

  /** Read a File object as a base64 string (without the data: prefix). */
  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error('Could not read the file.'));
      reader.readAsDataURL(file);
    });
  }

  // ── Tree state helpers ─────────────────────────────────────────────────────

  /** Load (or reload) the children of a directory into the cache. */
  async function reloadChildren(dirPath) {
    try {
      const data = await apiClient.tree(dirPath);
      state.children.set(dirPath, data.entries || []);
      return data.entries || [];
    } catch (err) {
      state.children.set(dirPath, []);
      setStatus(err.message, true);
      return [];
    }
  }

  /** Expand a directory (and its ancestors) so the entry becomes visible. */
  async function ensureExpanded(dirPath) {
    const parts = dirPath ? dirPath.split('/') : [];
    let acc = '';
    state.expanded.add('');
    await reloadChildren('');
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      state.expanded.add(acc);
      await reloadChildren(acc);
    }
  }

  /** Toggle a directory's expansion state. */
  async function toggleDirectory(dirPath) {
    if (state.expanded.has(dirPath)) {
      state.expanded.delete(dirPath);
      render();
      return;
    }
    state.expanded.add(dirPath);
    state.selected = dirPath;
    render();
    await reloadChildren(dirPath);
    render();
  }

  // ── Rendering ──────────────────────────────────────────────────────────────

  /** Build the row element for a directory. */
  function renderDirectory(dirPath, label) {
    const node = document.createElement('div');
    node.className = 'tree__node';

    const row = document.createElement('div');
    row.className = 'tree__row' + (state.selected === dirPath ? ' tree__row--selected' : '');

    const chevron = document.createElement('span');
    chevron.className = 'tree__chevron';
    chevron.textContent = state.expanded.has(dirPath) ? '▾' : '▸';

    const icon = document.createElement('span');
    icon.className = 'tree__icon tree__icon--dir';
    icon.textContent = '📁';

    const name = document.createElement('span');
    name.className = 'tree__name';
    name.textContent = label;

    row.appendChild(chevron);
    row.appendChild(icon);
    row.appendChild(name);

    row.addEventListener('click', (e) => {
      e.stopPropagation();
      state.selected = dirPath;
      toggleDirectory(dirPath);
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      state.selected = dirPath;
      showContextMenu(e, { path: dirPath, name: label, type: 'dir' });
    });

    node.appendChild(row);

    if (state.expanded.has(dirPath)) {
      const box = document.createElement('div');
      box.className = 'tree__children';
      const entries = state.children.get(dirPath) || [];
      for (const entry of entries) {
        box.appendChild(entry.type === 'dir'
          ? renderDirectory(entry.path, entry.name)
          : renderFile(entry));
      }
      node.appendChild(box);
    }

    return node;
  }

  /** Build the row element for a file. */
  function renderFile(entry) {
    const row = document.createElement('div');
    row.className = 'tree__row tree__row--file';

    const spacer = document.createElement('span');
    spacer.className = 'tree__chevron';

    const icon = document.createElement('span');
    icon.className = 'tree__icon tree__icon--file';
    icon.textContent = fileIcon(entry.ext);

    const name = document.createElement('span');
    name.className = 'tree__name';
    name.textContent = entry.name;

    row.appendChild(spacer);
    row.appendChild(icon);
    row.appendChild(name);

    row.addEventListener('click', (e) => {
      e.stopPropagation();
      state.selected = entry.path.includes('/')
        ? entry.path.slice(0, entry.path.lastIndexOf('/'))
        : '';
      render();
      openEntry(entry);
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      showContextMenu(e, entry);
    });

    return row;
  }

  /** Icon for a file, based on its extension. */
  function fileIcon(ext) {
    switch (ext) {
      case 'java':   return '☕';
      case 'py':     return '🐍';
      case 'c':      return '🇨';
      case 'cpp':    return '➕';
      case 'js':     return '📜';
      case 'ts':     return '📘';
      case 'h':      return '📗';
      default:       return '📄';
    }
  }

  /** Re-render the whole tree. */
  function render() {
    const container = $tree();
    if (!container) return;
    container.innerHTML = '';
    container.appendChild(renderDirectory('', 'workspace'));
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /** Reload the tree from the server, keeping the expanded directories. */
  async function refresh() {
    state.expanded.add('');
    const expanded = Array.from(state.expanded);
    for (const dir of expanded) {
      await reloadChildren(dir);
    }
    render();
  }

  return {
    /**
     * Wire up the panel.
     *
     * @param {{ onOpenFile?: Function, onStatus?: Function }} handlers
     */
    async init(handlers = {}) {
      state.onOpenFile = handlers.onOpenFile || null;
      state.onStatus   = handlers.onStatus   || null;
      state.onRenamed  = handlers.onRenamed  || null;
      state.onDeleted  = handlers.onDeleted  || null;

      // Toolbar buttons
      const bind = (id, fn) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('click', fn);
      };

      bind('btn-new-file', () => createFile(state.selected));
      bind('btn-new-dir',  () => createDirectory(state.selected));
      bind('btn-refresh-tree', async () => {
        await refresh();
        setStatus('Workspace refreshed');
      });
      bind('btn-upload', () => {
        const picker = document.getElementById('ws-upload-input');
        if (picker) picker.click();
      });

      const picker = document.getElementById('ws-upload-input');
      if (picker) {
        picker.addEventListener('change', async () => {
          await handleUpload(picker.files);
          picker.value = '';
        });
      }

      // Close the context menu on any outside click.
      document.addEventListener('click', hideContextMenu);
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') hideContextMenu();
      });

      await refresh();
    },

    refresh,

    /** The directory new files / folders are created in. */
    selectedDirectory() {
      return state.selected;
    },

    /** Expose the modal so the editor can ask for a "save as" path. */
    prompt: promptModal,
  };
})();
