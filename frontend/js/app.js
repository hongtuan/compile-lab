/**
 * app.js — Multi-language Online Compiler frontend
 *
 * Responsibilities:
 *   - Bootstrap Monaco Editor with per-language syntax highlighting.
 *   - Tab management: every open file gets its own Monaco model, so undo
 *     stacks and scroll positions stay independent.
 *   - File mode: open a file saved in the workspace, edit it, save it back.
 *   - Draft mode: the classic "type code in the editor and hit Run" flow,
 *     which still runs in a throw-away temp directory.
 *   - Unsaved-changes guard: closing a dirty tab (or the page) asks first.
 *   - Clipboard: Copy (whole file) and Paste (at the cursor), both with a
 *     fallback for browsers that expose no Clipboard API (plain HTTP) —
 *     the paste target takes the native Ctrl+V and drops the text at the
 *     remembered cursor position.
 *   - Language selector: switches Monaco mode, boilerplate, filename, footer.
 *   - Example selector: language-filtered snippets.
 *   - Render stdout / stderr results with stage badges.
 *   - Keyboard shortcuts: Ctrl+Enter → Run, Ctrl+S → Save, Ctrl+L → Clear.
 *   - Drag-to-resize splitters (sidebar and editor/output).
 *   - Dark / Light theme toggle.
 *   - Stdin toggle panel.
 *   - Strict Warnings toggle (visible for C / C++ only).
 */

'use strict';

// ─── Language configuration ──────────────────────────────────────────────────
// monacoId  : language identifier used by Monaco Editor
// label     : display text in the footer
// filename  : default file name used for drafts
// tabSize   : sensible default per language convention
const LANG_CONFIG = {
  java      : { monacoId: 'java',       label: 'Java 17',       filename: 'HelloWorld.java', tabSize: 4 },
  python    : { monacoId: 'python',     label: 'Python 3',      filename: 'program.py',      tabSize: 4 },
  c         : { monacoId: 'c',          label: 'C (gcc)',        filename: 'program.c',       tabSize: 4 },
  cpp       : { monacoId: 'cpp',        label: 'C++ (g++)',      filename: 'program.cpp',     tabSize: 4 },
  javascript: { monacoId: 'javascript', label: 'JavaScript',     filename: 'program.js',      tabSize: 2 },
  typescript: { monacoId: 'typescript', label: 'TypeScript',     filename: 'program.ts',      tabSize: 2 },
};

/** File extension → language key, used when a workspace file is opened. */
const EXT_TO_LANG = {
  java      : 'java',
  py        : 'python',
  c         : 'c',
  cpp       : 'cpp',
  cc        : 'cpp',
  cxx       : 'cpp',
  js        : 'javascript',
  mjs       : 'javascript',
  cjs       : 'javascript',
  ts        : 'typescript',
};

// ─── Code examples (keyed by example ID, include data-lang) ─────────────────
const EXAMPLES = {
  // ── Java ──────────────────────────────────────────────────────────────────
  java_hello: {
    lang : 'java',
    code : `public class HelloWorld {
    public static void main(String[] args) {
        System.out.println("Hello, World!");
    }
}`,
  },
  java_fibonacci: {
    lang : 'java',
    code : `public class Fibonacci {
    public static void main(String[] args) {
        int n = 10, a = 0, b = 1;
        System.out.print("Fibonacci: " + a + " " + b);
        for (int i = 2; i < n; i++) {
            int c = a + b;
            System.out.print(" " + c);
            a = b; b = c;
        }
        System.out.println();
    }
}`,
  },
  java_scanner: {
    lang : 'java',
    stdin: 'Alice',
    code : `import java.util.Scanner;

public class ReadInput {
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        System.out.print("Enter your name: ");
        String name = sc.nextLine();
        System.out.println("Welcome, " + name + "!");
        sc.close();
    }
}`,
  },
  java_bubbleSort: {
    lang : 'java',
    code : `import java.util.Arrays;

public class BubbleSort {
    static void bubbleSort(int[] arr) {
        int n = arr.length;
        for (int i = 0; i < n - 1; i++)
            for (int j = 0; j < n - i - 1; j++)
                if (arr[j] > arr[j + 1]) {
                    int tmp = arr[j]; arr[j] = arr[j+1]; arr[j+1] = tmp;
                }
    }
    public static void main(String[] args) {
        int[] arr = {64, 34, 25, 12, 22, 11, 90};
        bubbleSort(arr);
        System.out.println("Sorted: " + Arrays.toString(arr));
    }
}`,
  },
  java_factorial: {
    lang : 'java',
    code : `public class Factorial {
    static long factorial(int n) {
        return (n <= 1) ? 1 : n * factorial(n - 1);
    }
    public static void main(String[] args) {
        for (int i = 1; i <= 10; i++)
            System.out.println(i + "! = " + factorial(i));
    }
}`,
  },
  java_infinite: {
    lang : 'java',
    code : `public class InfiniteLoop {
    public static void main(String[] args) {
        System.out.println("Starting infinite loop...");
        while (true) { /* killed after 5 s */ }
    }
}`,
  },

  // ── Python ────────────────────────────────────────────────────────────────
  py_hello: {
    lang : 'python',
    code : `print("Hello, World!")`,
  },
  py_fibonacci: {
    lang : 'python',
    code : `a, b = 0, 1
result = []
for _ in range(10):
    result.append(a)
    a, b = b, a + b
print("Fibonacci:", result)`,
  },
  py_input: {
    lang : 'python',
    stdin: 'Alice',
    code : `name = input("Enter your name: ")
print(f"Welcome, {name}!")`,
  },
  py_infinite: {
    lang : 'python',
    code : `print("Starting infinite loop...")
while True:
    pass  # killed after 5 s`,
  },

  // ── C ─────────────────────────────────────────────────────────────────────
  c_hello: {
    lang : 'c',
    code : `#include <stdio.h>

int main() {
    printf("Hello, World!\\n");
    return 0;
}`,
  },
  c_scanf: {
    lang : 'c',
    stdin: '7',
    code : `#include <stdio.h>

int main() {
    int n;
    printf("Enter a number: ");
    scanf("%d", &n);
    printf("Square of %d = %d\\n", n, n * n);
    return 0;
}`,
  },
  c_infinite: {
    lang : 'c',
    code : `#include <stdio.h>

int main() {
    printf("Starting infinite loop...\\n");
    while (1) { /* killed after 5 s */ }
    return 0;
}`,
  },

  // ── C++ ───────────────────────────────────────────────────────────────────
  cpp_hello: {
    lang : 'cpp',
    code : `#include <iostream>

int main() {
    std::cout << "Hello, World!" << std::endl;
    return 0;
}`,
  },
  cpp_cin: {
    lang : 'cpp',
    stdin: 'Alice',
    code : `#include <iostream>
#include <string>

int main() {
    std::string name;
    std::cout << "Enter your name: ";
    std::getline(std::cin, name);
    std::cout << "Welcome, " << name << "!" << std::endl;
    return 0;
}`,
  },
  cpp_infinite: {
    lang : 'cpp',
    code : `#include <iostream>

int main() {
    std::cout << "Starting infinite loop..." << std::endl;
    while (true) { /* killed after 5 s */ }
    return 0;
}`,
  },

  // ── JavaScript ────────────────────────────────────────────────────────────
  js_hello: {
    lang : 'javascript',
    code : `console.log("Hello, World!");`,
  },
  js_arrow: {
    lang : 'javascript',
    code : `const greet = (name) => \`Hello, \${name}!\`;

const names = ["Alice", "Bob", "Carol"];
names.forEach(name => console.log(greet(name)));`,
  },
  js_infinite: {
    lang : 'javascript',
    code : `console.log("Starting infinite loop...");
while (true) { /* killed after 5 s */ }`,
  },

  // ── TypeScript ────────────────────────────────────────────────────────────
  ts_hello: {
    lang : 'typescript',
    code : `const msg: string = "Hello, World!";
console.log(msg);`,
  },
  ts_interface: {
    lang : 'typescript',
    code : `interface Person {
    name: string;
    age : number;
}

function greet(p: Person): string {
    return \`Hello, \${p.name}! You are \${p.age} years old.\`;
}

const alice: Person = { name: "Alice", age: 30 };
console.log(greet(alice));`,
  },
  ts_infinite: {
    lang : 'typescript',
    code : `console.log("Starting infinite loop...");
while (true) { /* killed after 5 s */ }`,
  },
};

// ── Default boilerplate per language (shown when switching) ──────────────────
const BOILERPLATES = {
  java      : EXAMPLES.java_hello.code,
  python    : EXAMPLES.py_hello.code,
  c         : EXAMPLES.c_hello.code,
  cpp       : EXAMPLES.cpp_hello.code,
  javascript: EXAMPLES.js_hello.code,
  typescript: EXAMPLES.ts_hello.code,
};

// ─── DOM references ──────────────────────────────────────────────────────────
const $langSel     = document.getElementById('lang-select');
const $btnRun      = document.getElementById('btn-run');
const $btnTheme    = document.getElementById('btn-theme');
const $btnClear    = document.getElementById('btn-clear-output');
const $btnCopy     = document.getElementById('btn-copy-code');
const $btnPaste    = document.getElementById('btn-paste-code');
const $btnSave     = document.getElementById('btn-save-code');
const $pasteTarget = document.getElementById('paste-target');
const $pasteTargetInput = document.getElementById('paste-target-input');
const $btnPasteCancel  = document.getElementById('btn-paste-cancel');
const $btnStdin    = document.getElementById('btn-toggle-stdin');
const $exampleSel  = document.getElementById('example-select');
const $outputTerm  = document.getElementById('output-terminal');
const $stdinSection= document.getElementById('stdin-section');
const $stdinArea   = document.getElementById('stdin-textarea');
const $footerLangTxt = document.getElementById('footer-lang-text');
const $footerPos   = document.getElementById('footer-pos');
const $footerStatus= document.getElementById('footer-status');
const $editorPanel = document.getElementById('editor-panel');
const $outputPanel = document.getElementById('output-panel');
const $resizer     = document.getElementById('resizer');
const $sidebar     = document.getElementById('file-sidebar');
const $sidebarResizer = document.getElementById('sidebar-resizer');
const $tabBar      = document.getElementById('tab-bar');
const $editorFilename = document.getElementById('editor-filename');
const $javaClassInput = document.getElementById('java-class-name');
const $javaExt        = document.getElementById('java-ext');
// Strict Warnings toggle (C / C++ only)
const $strictLabel  = document.getElementById('strict-warnings-label');
const $strictToggle = document.getElementById('strict-warnings-toggle');

// ─── State ───────────────────────────────────────────────────────────────────
let monacoEditor    = null;
let isRunning       = false;
let isDarkTheme     = true;
let currentLanguage = 'c';

/**
 * Open tabs, keyed by an internal id.
 *   draft:1         — an unsaved buffer
 *   file:src/Main.java — a file that lives in the workspace
 */
const tabs = new Map();
let activeTab  = null;
let draftSeq    = 0;

/**
 * Cache all example options on startup so we can filter them by rebuilding the <select>.
 * This is more robust than using `hidden` or `display: none` which some browsers ignore.
 */
const ALL_EXAMPLE_OPTIONS = Array.from($exampleSel.querySelectorAll('option[data-lang]'));

// ─── Monaco bootstrap ─────────────────────────────────────────────────────────

require.config({
  paths: { vs: 'https://cdn.jsdelivr.net/npm/monaco-editor@0.47.0/min/vs' },
});

require(['vs/editor/editor.main'], () => {
  monacoEditor = monaco.editor.create(document.getElementById('monaco-editor'), {
    language           : 'java',
    theme              : 'vs-dark',
    fontSize           : 14,
    fontFamily         : "'JetBrains Mono','Fira Code','Cascadia Code','Consolas',monospace",
    fontLigatures      : true,
    minimap            : { enabled: false },
    scrollBeyondLastLine: false,
    automaticLayout    : true,
    tabSize            : 4,
    wordWrap           : 'on',
    renderLineHighlight: 'line',
    smoothScrolling    : true,
    cursorBlinking     : 'smooth',
    padding            : { top: 12, bottom: 12 },
    lineNumbersMinChars: 3,
  });

  monacoEditor.onDidChangeCursorPosition((e) => {
    const { lineNumber, column } = e.position;
    $footerPos.textContent = `Ln ${lineNumber}, Col ${column}`;
  });

  monacoEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, runCode);
  monacoEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS,  saveActive);
  monacoEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyL,  clearOutput);

  // The editor starts on an unsaved C buffer.
  openDraft('c');
});

// ─── Tab management ──────────────────────────────────────────────────────────

/**
 * Create an unsaved buffer (the classic "type and run" flow).
 *
 * @param {string} lang
 * @param {string} [content]
 * @returns {Object} the new tab
 */
function openDraft(lang, content = BOILERPLATES[lang]) {
  if (!LANG_CONFIG[lang]) lang = 'java';

  const model  = monaco.editor.createModel(content, LANG_CONFIG[lang].monacoId);
  const tab    = { key: `draft:${++draftSeq}`, path: null, name: 'Untitled', language: lang, model, dirty: false };

  tabs.set(tab.key, tab);
  model.onDidChangeContent(() => { tab.dirty = true; renderTabs(); });

  activateTab(tab);
  return tab;
}

/**
 * Open a file that lives in the workspace.
 *
 * @param {string} filePath  workspace-relative path
 * @param {Object} [entry]   tree entry (used for the file name)
 * @returns {Promise<Object|null>}
 */
async function openWorkspaceFile(filePath, entry) {
  const existing = Array.from(tabs.values()).find((t) => t.path === filePath);
  if (existing) { activateTab(existing); return existing; }

  try {
    const res  = await fetch(`/api/workspace/file?path=${encodeURIComponent(filePath)}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || 'Could not open the file.');

    const lang  = languageForPath(filePath);
    const model = monaco.editor.createModel(
      body.content,
      LANG_CONFIG[lang] ? LANG_CONFIG[lang].monacoId : 'plaintext'
    );

    const tab = {
      key     : `file:${filePath}`,
      path    : filePath,
      name    : (entry && entry.name) || filePath.split('/').pop(),
      language: lang,
      model,
      dirty   : false,
    };

    tabs.set(tab.key, tab);
    model.onDidChangeContent(() => { tab.dirty = true; renderTabs(); });

    activateTab(tab);
    return tab;
  } catch (err) {
    renderOutput({ success: false, error: err.message, stage: 'server' });
    return null;
  }
}

/** Language of a workspace file, derived from its extension. */
function languageForPath(filePath) {
  const ext = (filePath.split('.').pop() || '').toLowerCase();
  return EXT_TO_LANG[ext] || null;
}

/** Make a tab the visible one and sync every piece of chrome with it. */
function activateTab(tab) {
  if (!tab) return;

  activeTab      = tab;
  currentLanguage = tab.language;

  if (monacoEditor && tab.model) {
    monacoEditor.setModel(tab.model);
    monacoEditor.updateOptions({ tabSize: LANG_CONFIG[tab.language]?.tabSize || 4 });
  }

  $langSel.value = tab.language;

  renderTabs();
  updateEditorHeader();
  updateFooterLanguage();
  updateStrictToggle();
  filterExamples(tab.language);
}

/** Close a tab and dispose its Monaco model. */
function closeTab(tab) {
  if (!tab) return;

  const wasActive = tab === activeTab;
  tabs.delete(tab.key);
  tab.model?.dispose();

  if (wasActive) {
    const next = tabs.values().next().value;
    if (next) activateTab(next);
    else openDraft(currentLanguage || 'c');
  } else {
    renderTabs();
  }
}

/** Re-render the tab bar. File names are inserted with textContent. */
function renderTabs() {
  if (!$tabBar) return;
  $tabBar.innerHTML = '';

  for (const tab of tabs.values()) {
    const el = document.createElement('div');
    el.className = 'tab' + (tab === activeTab ? ' tab--active' : '');
    el.setAttribute('role', 'tab');
    el.title = tab.path || 'Unsaved buffer';

    const name = document.createElement('span');
    name.className = 'tab__name';
    name.textContent = tab.name;

    const dot = document.createElement('span');
    dot.className = 'tab__dot' + (tab.dirty ? ' tab__dot--dirty' : '');

    const close = document.createElement('span');
    close.className = 'tab__close';
    close.textContent = '×';
    close.title = 'Close';
    close.addEventListener('click', (e) => { e.stopPropagation(); requestCloseTab(tab); });

    el.appendChild(name);
    el.appendChild(dot);
    el.appendChild(close);
    el.addEventListener('click', () => activateTab(tab));

    $tabBar.appendChild(el);
  }
}

/** Sync the editor header (file path / Java class input) with the active tab. */
function updateEditorHeader() {
  const tab = activeTab;
  if (!tab) return;

  if (tab.path) {
    // A saved file: show its path, the file name governs the Java class name.
    $editorFilename.style.display = 'inline';
    $editorFilename.textContent  = tab.path;
    $javaClassInput.style.display = 'none';
    $javaExt.style.display        = 'none';
    return;
  }

  // A draft: fall back to the language defaults.
  const cfg = LANG_CONFIG[tab.language] || LANG_CONFIG.java;

  if (tab.language === 'java') {
    $editorFilename.style.display = 'none';
    $javaClassInput.style.display = 'inline-block';
    $javaExt.style.display        = 'inline-block';
    if (!$javaClassInput.value) $javaClassInput.value = 'HelloWorld';
  } else {
    $editorFilename.style.display = 'inline';
    $editorFilename.textContent  = cfg.filename;
    $javaClassInput.style.display = 'none';
    $javaExt.style.display        = 'none';
  }
}

/** Update the language shown in the footer status bar. */
function updateFooterLanguage() {
  const tab = activeTab;
  if (!tab) return;
  $footerLangTxt.textContent = (LANG_CONFIG[tab.language] || LANG_CONFIG.java).label;
}

/** Show the Strict Warnings toggle only for C and C++. */
function updateStrictToggle() {
  const tab = activeTab;
  const lang = tab ? tab.language : currentLanguage;
  const isCC = lang === 'c' || lang === 'cpp';

  $strictLabel.style.display = isCC ? 'flex' : 'none';
  if (!isCC) {
    $strictToggle.checked = false;
    $strictToggle.setAttribute('aria-checked', 'false');
  }
}

// ─── Language switching ──────────────────────────────────────────────────────

/**
 * Handle a language selection.
 *
 * When a saved file is open the language is dictated by that file, so the
 * selection opens a fresh draft instead of rewriting the file's buffer.
 */
function switchLanguage(lang) {
  if (!LANG_CONFIG[lang]) return;

  const tab = activeTab;
  if (!tab || tab.path !== null) {
    openDraft(lang);
    return;
  }

  // Draft tab: swap in the boilerplate for the newly chosen language.
  tab.language = lang;
  monaco.editor.setModelLanguage(tab.model, LANG_CONFIG[lang].monacoId);
  tab.model.setValue(BOILERPLATES[lang]);
  tab.dirty = true;

  activateTab(tab);

  // Clear stdin and output
  $stdinArea.value = '';
  clearOutput();
}

/** Show only example <option> elements that match the active language */
function filterExamples(lang) {
  // Clear current options except the placeholder
  const placeholder = $exampleSel.querySelector('option[value=""]');
  $exampleSel.innerHTML = '';
  if (placeholder) $exampleSel.appendChild(placeholder);

  // Append matching options from our cache
  ALL_EXAMPLE_OPTIONS.forEach((opt) => {
    if (opt.dataset.lang === lang) {
      $exampleSel.appendChild(opt);
    }
  });
  $exampleSel.value = ''; // reset selection
}

// ─── Saving ──────────────────────────────────────────────────────────────────

/**
 * Save the active tab.
 *
 * A draft without a path asks for one first ("save as").
 *
 * @returns {Promise<boolean>} whether the file was saved
 */
async function saveActive() {
  const tab = activeTab;
  if (!tab || !monacoEditor) return false;

  return saveTabWithPrompt(tab);
}

/**
 * Write a tab's content to the workspace.
 *
 * @param {Object} tab
 * @param {string} target  workspace-relative path
 * @returns {Promise<boolean>}
 */
async function saveTab(tab, target) {
  try {
    const res  = await fetch('/api/workspace/file', {
      method : 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body   : JSON.stringify({ path: target, content: tab.model.getValue() }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || 'Could not save the file.');

    // A draft that has just been written becomes a real file tab.
    if (!tab.path) {
      tabs.delete(tab.key);
      tab.key  = `file:${target}`;
      tab.path = target;
      tab.name = target.split('/').pop();
      tabs.set(tab.key, tab);
    }

    tab.dirty = false;
    renderTabs();
    updateEditorHeader();
    await Workspace.refresh();
    setFooterMessage(`Saved ${target}`);
    return true;
  } catch (err) {
    renderOutput({ success: false, error: err.message, stage: 'server' });
    return false;
  }
}

// ─── Unsaved-changes guard ───────────────────────────────────────────────────

/**
 * Show the confirm dialog and resolve with the user's choice.
 *
 * @param {string} title
 * @param {string} message
 * @returns {Promise<'save'|'discard'|'cancel'>}
 */
function confirmModal(title, message) {
  const backdrop = document.getElementById('ws-confirm');
  const titleEl  = document.getElementById('ws-confirm-title');
  const msgEl    = document.getElementById('ws-confirm-message');
  const saveBtn  = document.getElementById('ws-confirm-save');
  const discard  = document.getElementById('ws-confirm-discard');
  const cancelBtn= document.getElementById('ws-confirm-cancel');

  if (!backdrop) return Promise.resolve('cancel');

  titleEl.textContent = title || '';
  msgEl.textContent   = message || '';

  return new Promise((resolve) => {
    let settled = false;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      backdrop.hidden = true;
      saveBtn.removeEventListener('click', onSave);
      discard.removeEventListener('click', onDiscard);
      cancelBtn.removeEventListener('click', onCancel);
      backdrop.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKeydown, true);
      resolve(value);
    };

    const onSave    = () => finish('save');
    const onDiscard = () => finish('discard');
    const onCancel  = () => finish('cancel');
    const onBackdrop = (e) => { if (e.target === backdrop) onCancel(); };
    const onKeydown = (e) => {
      // Ignore Enter while an IME composition is in progress (see the same
      // guard in workspace.js → promptModal).
      if (e.isComposing || e.keyCode === 229) return;

      if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      else if (e.key === 'Enter') { e.preventDefault(); onSave(); }
    };

    saveBtn.addEventListener('click', onSave);
    discard.addEventListener('click', onDiscard);
    cancelBtn.addEventListener('click', onCancel);
    backdrop.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKeydown, true);

    backdrop.hidden = false;
    saveBtn.focus();
  });
}

/**
 * Save a tab, asking for a path first when it has never been written.
 *
 * @param {Object} tab
 * @returns {Promise<boolean>} whether the content was saved
 */
async function saveTabWithPrompt(tab) {
  if (!tab) return false;
  if (tab.path) return saveTab(tab, tab.path);

  const dir       = Workspace.selectedDirectory();
  const suggested = `${dir ? `${dir}/` : ''}${LANG_CONFIG[tab.language].filename}`;

  const target = await Workspace.prompt({
    title  : 'Save file as',
    value  : suggested,
    hint   : 'Path relative to the workspace root, e.g. src/Main.java',
    okText : 'Save',
  });
  if (!target) return false;

  return saveTab(tab, target);
}

/**
 * Close a tab — asking to save first when its buffer has unsaved changes.
 *
 * @param {Object} tab
 * @returns {Promise<void>}
 */
async function requestCloseTab(tab) {
  if (!tab) return;

  if (tab.dirty) {
    const choice = await confirmModal(
      'Unsaved changes',
      `"${tab.name}" has unsaved changes. Save them before closing?`
    );

    if (choice === 'cancel') return;

    if (choice === 'save') {
      const saved = await saveTabWithPrompt(tab);
      // Saving was cancelled or failed → keep the tab open.
      if (!saved) return;
    }
  }

  closeTab(tab);
}

// ─── Run code ─────────────────────────────────────────────────────────────────

async function runCode() {
  if (isRunning || !monacoEditor) return;

  const tab            = activeTab;
  const sourceCode     = tab ? tab.model.getValue() : monacoEditor.getValue();
  const stdin          = $stdinArea.value;
  const strictWarnings = $strictToggle.checked;
  const fileName       = $javaClassInput.value;

  if (!sourceCode.trim()) {
    renderOutput({ success: false, error: 'Editor is empty.', stage: 'validation' });
    return;
  }

  setRunning(true);
  showRunningState();

  try {
    let response;

    if (tab && tab.path) {
      // File mode — save pending edits first, then compile the file in place
      // so it can use the files that sit next to it.
      if (tab.dirty) {
        const saved = await saveTab(tab, tab.path);
        if (!saved) { setRunning(false); return; }
      }

      response = await fetch('/api/compile-file', {
        method : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body   : JSON.stringify({ path: tab.path, stdin, strictWarnings }),
      });
    } else {
      // Draft mode — compile in a throw-away temp directory (unchanged flow).
      response = await fetch('/api/compile', {
        method : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body   : JSON.stringify({
          sourceCode,
          language: tab ? tab.language : currentLanguage,
          stdin,
          strictWarnings,
          fileName,
        }),
      });
    }

    if (!response.ok && response.status !== 200) {
      let body = {};
      try { body = await response.json(); } catch (_) {}
      renderOutput({
        success: false,
        error  : body.error || `Server returned HTTP ${response.status}`,
        stage  : body.stage || 'server',
      });
      return;
    }

    renderOutput(await response.json());

  } catch (err) {
    renderOutput({ success: false, error: `Network error: ${err.message}`, stage: 'network' });
  } finally {
    setRunning(false);
  }
}

// ─── Render output ────────────────────────────────────────────────────────────

function renderOutput(result) {
  const { success, output = '', error = '', stage = '', executionTime } = result;
  let html = '';

  if      (stage === 'timeout')                  html += badge('timeout', '⏱ Timeout');
  else if (stage === 'compilation')              html += badge('error',   '✖ Compile Error');
  else if (stage === 'validation')               html += badge('error',   '✖ Validation Error');
  else if (stage === 'execution' && !success)    html += badge('error',   '✖ Runtime Error');
  else if (success)                              html += badge('success', '✔ Success');
  else                                           html += badge('error',   '✖ Error');

  if (output) html += `<span class="out-success">${escHtml(output)}</span>`;

  if (error) {
    const cls = stage === 'timeout' ? 'out-timeout' : 'out-error';
    if (output) html += '\n';
    html += `<span class="${cls}">${escHtml(error)}</span>`;
  }

  if (!output && !error) html += '<span class="out-info">Program produced no output.</span>';

  if (typeof executionTime === 'number') {
    html += `\n<span class="exec-time">Finished in ${executionTime} ms</span>`;
  }

  $outputTerm.innerHTML = html;
  updateFooterStatus(success, stage);
}

function badge(type, text) {
  return `<div class="stage-badge ${type}">${text}</div>`;
}

function showRunningState() {
  const label = LANG_CONFIG[currentLanguage]?.label ?? currentLanguage;
  $outputTerm.innerHTML =
    '<div class="stage-badge running">● Running…</div>' +
    `<span class="out-info">Compiling and executing your ${label} code…</span>`;
}

function clearOutput() {
  $outputTerm.innerHTML = '<span class="out-placeholder">Output will appear here after you click Run.</span>';
  updateFooterStatus(null);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function setRunning(state) {
  isRunning = state;
  $btnRun.disabled = state;
  $btnRun.classList.toggle('running', state);
}

/** Show a short-lived message in the footer. */
function setFooterMessage(message) {
  const el = document.getElementById('workspace-status');
  if (el) {
    el.textContent = message;
    clearTimeout(setFooterMessage._timer);
    setFooterMessage._timer = setTimeout(() => { el.textContent = ''; }, 3000);
  }
}

function updateFooterStatus(success, stage) {
  const dot = $footerStatus.querySelector('.footer__dot');
  if (success === null) {
    dot.className = 'footer__dot';
    $footerStatus.lastChild.textContent = ' Ready';
  } else if (success) {
    dot.className = 'footer__dot green';
    $footerStatus.lastChild.textContent = ' Success';
  } else if (stage === 'timeout') {
    dot.className = 'footer__dot yellow';
    $footerStatus.lastChild.textContent = ' Timed out';
  } else {
    dot.className = 'footer__dot red';
    $footerStatus.lastChild.textContent = ' Error';
  }
}

// ─── Clipboard ────────────────────────────────────────────────────────────────
// The async Clipboard API only exists in a *secure context* (HTTPS or
// localhost). When the app is served over plain HTTP — e.g. an IP address on
// the LAN — `navigator.clipboard` is undefined and every copy silently does
// nothing. Both helpers therefore fall back to the legacy
// `document.execCommand()` route, which works in those contexts.

/**
 * Copy text to the system clipboard.
 *
 * @param {string} text
 * @returns {Promise<boolean>} whether the text made it into the clipboard
 */
async function copyToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      /* Permission denied — fall through to the legacy route. */
    }
  }

  // Legacy fallback: a hidden textarea + execCommand('copy').
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top      = '-1000px';
  ta.style.opacity  = '0';
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, ta.value.length);

  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (_) {
    ok = false;
  }
  ta.remove();
  return ok;
}

/**
 * Read text from the system clipboard.
 *
 * @returns {Promise<string|null>} the clipboard text ('' when the clipboard
 *          is empty), or null when the clipboard cannot be read at all
 */
async function readClipboardText() {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      return await navigator.clipboard.readText();
    } catch (_) {
      /* Permission denied — fall through to the legacy route. */
    }
  }

  // Legacy fallback: a focused hidden textarea + execCommand('paste').
  // This only works in a browser that allows the paste command on an
  // editable element and when the call comes from a user gesture.
  const ta = document.createElement('textarea');
  ta.style.position = 'fixed';
  ta.style.top      = '-1000px';
  ta.style.opacity  = '0';
  document.body.appendChild(ta);
  ta.focus();

  let text = null;
  try {
    if (document.execCommand('paste')) text = ta.value;
  } catch (_) {
    text = null;
  }
  ta.remove();
  return text;
}

/** The full text of the active tab (or of whatever the editor holds). */
function currentSource() {
  if (activeTab && activeTab.model) return activeTab.model.getValue();
  return monacoEditor ? monacoEditor.getValue() : '';
}

/** Insert text at the current cursor position of the active editor. */
function insertAtCursor(text) {
  if (!monacoEditor) return;
  const selection = monacoEditor.getSelection() || new monaco.Range(1, 1, 1, 1);
  monacoEditor.executeEdits('paste', [{
    range          : selection,
    text           : text,
    forceMoveMarkers: true,
  }]);
  monacoEditor.focus();
}

/** Select the whole buffer of the active editor. */
function selectAllInEditor() {
  if (!monacoEditor) return;
  const model = monacoEditor.getModel();
  if (!model) return;
  monacoEditor.setSelection(model.getFullModelRange());
  monacoEditor.focus();
}

// ─── Paste target ────────────────────────────────────────────────────────────
// Browsers hand out clipboard content to a *native* paste event only. The
// programmatic routes (`navigator.clipboard.readText` and
// `document.execCommand('paste')`) are both unavailable on a page served over
// plain HTTP — Chrome allows execCommand('copy') but refuses to paste.
//
// So when a read is not possible, the Paste button opens a small textarea:
// the user presses Ctrl+V there (a native paste, always allowed) and the
// captured text is inserted at the cursor position of the editor.

/** The editor selection the paste target remembers. */
let pasteAnchor = null;

/** Open the paste target and remember where the text has to land. */
function openPasteTarget() {
  if (!$pasteTarget) return;

  pasteAnchor = monacoEditor ? monacoEditor.getSelection() : null;

  $pasteTarget.hidden = false;
  $pasteTargetInput.value = '';
  $pasteTargetInput.focus();
  $pasteTargetInput.select();
}

/** Close the paste target without inserting anything. */
function closePasteTarget() {
  if (!$pasteTarget) return;
  $pasteTarget.hidden = true;
  $pasteTargetInput.value = '';
  pasteAnchor = null;
  if (monacoEditor) monacoEditor.focus();
}

/**
 * Insert text at a remembered position.
 *
 * @param {string} text
 * @param {Object} [anchor] the range to insert at (defaults to the current
 *        cursor position)
 */
function insertAtAnchor(text, anchor) {
  if (!monacoEditor) return;

  const range = anchor
    || monacoEditor.getSelection()
    || new monaco.Range(1, 1, 1, 1);

  monacoEditor.executeEdits('paste', [{
    range           : range,
    text            : text,
    forceMoveMarkers: true,
  }]);
  monacoEditor.focus();
  pasteAnchor = null;
}

// ─── Event listeners ──────────────────────────────────────────────────────────
$langSel.addEventListener('change', () => switchLanguage($langSel.value));

$btnRun.addEventListener('click', runCode);

$btnTheme.addEventListener('click', () => {
  isDarkTheme = !isDarkTheme;
  document.body.classList.toggle('theme-light', !isDarkTheme);
  if (monacoEditor) monaco.editor.setTheme(isDarkTheme ? 'vs-dark' : 'vs');
  $btnTheme.title     = isDarkTheme ? 'Switch to Light Theme' : 'Switch to Dark Theme';
  $btnTheme.innerHTML = isDarkTheme ? sunIcon() : moonIcon();
});

$btnClear.addEventListener('click', clearOutput);

$btnSave.addEventListener('click', () => saveActive());

$btnCopy.addEventListener('click', async () => {
  if (!monacoEditor) return;

  const source = currentSource();
  const ok = await copyToClipboard(source);

  const orig = $btnCopy.textContent;
  $btnCopy.textContent = ok ? 'Copied!' : 'Copy failed';
  setTimeout(() => { $btnCopy.textContent = orig; }, 1500);

  if (ok) {
    setFooterMessage(`Copied ${source.length} characters to the clipboard`);
    return;
  }

  // The browser refuses every programmatic copy — select the whole buffer so
  // the user can still copy it with the native Ctrl+C.
  selectAllInEditor();
  setFooterMessage('This page may not write the clipboard — the code is selected, press Ctrl+C');
});

$btnPaste.addEventListener('click', async () => {
  if (!monacoEditor) return;

  const text = await readClipboardText();

  if (text === null) {
    // The browser refuses programmatic clipboard reads → let the user paste
    // natively into the paste target; the text lands at the cursor.
    openPasteTarget();
    setFooterMessage('Paste with Ctrl+V in the box — the text goes to the cursor position');
    return;
  }
  if (!text) {
    setFooterMessage('The clipboard is empty');
    return;
  }

  insertAtCursor(text);
  setFooterMessage(`Pasted ${text.length} characters at the cursor`);
});

// ─── Paste target events ─────────────────────────────────────────────────────

// A native paste (Ctrl+V) inside the target: take the text and insert it
// at the position the cursor had when the target was opened.
$pasteTargetInput.addEventListener('paste', (e) => {
  e.preventDefault();

  const data  = e.clipboardData || window.clipboardData;
  const text  = data ? (data.getData('text/plain') || data.getData('text')) : '';
  const anchor = pasteAnchor;

  closePasteTarget();

  if (!text) {
    setFooterMessage('The clipboard was empty');
    return;
  }

  insertAtAnchor(text, anchor);
  setFooterMessage(`Pasted ${text.length} characters at the cursor`);
});

// Ctrl+Enter confirms whatever sits in the target box (for browsers that
// paste into the box without firing a paste event).
$pasteTargetInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    closePasteTarget();
    return;
  }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    const text   = $pasteTargetInput.value;
    const anchor = pasteAnchor;
    closePasteTarget();
    if (text) {
      insertAtAnchor(text, anchor);
      setFooterMessage(`Pasted ${text.length} characters at the cursor`);
    }
  }
});

$btnPasteCancel.addEventListener('click', () => {
  closePasteTarget();
  setFooterMessage('Paste cancelled');
});

$btnStdin.addEventListener('click', () => {
  $stdinSection.classList.toggle('open');
  const isOpen = $stdinSection.classList.contains('open');
  $btnStdin.textContent  = isOpen ? 'Hide Input' : 'Input (stdin)';
  $btnStdin.setAttribute('aria-expanded', String(isOpen));
  $stdinSection.setAttribute('aria-hidden', String(!isOpen));
});

// Keep aria-checked in sync with the native checkbox for accessibility
$strictToggle.addEventListener('change', () => {
  $strictToggle.setAttribute('aria-checked', String($strictToggle.checked));
});

// Warn before the page goes away with unsaved changes in any tab.
window.addEventListener('beforeunload', (e) => {
  const hasUnsaved = Array.from(tabs.values()).some((t) => t.dirty);
  if (!hasUnsaved) return;
  e.preventDefault();
  e.returnValue = '';
});

$exampleSel.addEventListener('change', () => {
  const key = $exampleSel.value;
  const ex  = key && EXAMPLES[key];
  if (!ex || !monacoEditor) return;

  // Examples always land in a draft buffer — never in a saved file.
  const tab = (activeTab && !activeTab.path)
    ? activeTab
    : openDraft(ex.lang);

  if (tab.language !== ex.lang) {
    tab.language = ex.lang;
    monaco.editor.setModelLanguage(tab.model, LANG_CONFIG[ex.lang].monacoId);
  }

  tab.model.setValue(ex.code);
  tab.dirty = true;
  activateTab(tab);

  // Auto-update Java filename input to match the public class name in the example
  if (tab.language === 'java') {
    const match = ex.code.match(/public\s+class\s+(\w+)/);
    if (match) $javaClassInput.value = match[1];
  }

  if (ex.stdin) {
    $stdinArea.value = ex.stdin;
    $stdinSection.classList.add('open');
    $btnStdin.textContent = 'Hide Input';
  } else {
    $stdinArea.value = '';
  }

  $exampleSel.value = ''; // reset dropdown
  clearOutput();
});

// ─── Initialise the workspace file tree ───────────────────────────────────────
Workspace.init({
  onOpenFile: (path, entry) => openWorkspaceFile(path, entry),
  onStatus   : (message) => setFooterMessage(message),

  // A file was renamed or moved in the tree — follow it in the open tabs.
  onRenamed: (from, to) => {
    const tab = Array.from(tabs.values()).find((t) => t.path === from);
    if (!tab) return;
    tabs.delete(tab.key);
    tab.key  = `file:${to}`;
    tab.path = to;
    tab.name = to.split('/').pop();
    tabs.set(tab.key, tab);
    renderTabs();
    updateEditorHeader();
  },

  // A file was deleted in the tree — close its tab.
  onDeleted: (path) => {
    const tab = Array.from(tabs.values()).find((t) => t.path === path);
    if (tab) closeTab(tab);
  },
});

// ─── Initialise example filter for the default language ──────────────────────
filterExamples('c');

// ─── Drag-to-resize splitter ──────────────────────────────────────────────────
(function initResizer() {
  let dragging = false;
  let startX, startEditorW, startOutputW;

  $resizer.addEventListener('mousedown', (e) => {
    dragging = true;
    startX        = e.clientX;
    startEditorW  = $editorPanel.offsetWidth;
    startOutputW  = $outputPanel.offsetWidth;
    $resizer.classList.add('dragging');
    document.body.style.cursor    = 'col-resize';
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const newEditor = startEditorW + dx;
    const newOutput = startOutputW - dx;
    const min = 220;
    if (newEditor < min || newOutput < min) return;
    $editorPanel.style.flex = `0 0 ${newEditor}px`;
    $outputPanel.style.flex = `0 0 ${newOutput}px`;
  });

  document.addEventListener('mouseup', () => {
    if (dragging) {
      dragging = false;
      $resizer.classList.remove('dragging');
      document.body.style.cursor    = '';
      document.body.style.userSelect = '';
      if (monacoEditor) monacoEditor.layout();
    }
  });
})();

// ─── Drag-to-resize the file sidebar ──────────────────────────────────────────
(function initSidebarResizer() {
  if (!$sidebar || !$sidebarResizer) return;

  let dragging = false;
  let startX, startW;

  $sidebarResizer.addEventListener('mousedown', (e) => {
    dragging = true;
    startX = e.clientX;
    startW = $sidebar.offsetWidth;
    $sidebarResizer.classList.add('dragging');
    document.body.style.cursor    = 'col-resize';
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const width = Math.min(Math.max(startW + (e.clientX - startX), 160), 520);
    $sidebar.style.flex = `0 0 ${width}px`;
  });

  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    $sidebarResizer.classList.remove('dragging');
    document.body.style.cursor    = '';
    document.body.style.userSelect = '';
  });
})();

// ─── SVG icons ────────────────────────────────────────────────────────────────
function moonIcon() {
  return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
    <path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/>
  </svg>`;
}
function sunIcon() {
  return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
    <circle cx="12" cy="12" r="5"/>
    <line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/>
    <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
    <line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/>
    <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
  </svg>`;
}
