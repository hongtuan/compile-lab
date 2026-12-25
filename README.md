# Compile-Lab — Multi-Language Online Compiler

[![Build & Publish Docker Image](https://github.com/RynoCODE/compile-lab/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/RynoCODE/compile-lab/actions/workflows/docker-publish.yml)
[![Docker AMD64](https://img.shields.io/badge/docker-amd64-blue?logo=docker)](https://github.com/RynoCODE/compile-lab/pkgs/container/compile-lab)
[![Docker ARM64](https://img.shields.io/badge/docker-arm64-blue?logo=docker)](https://github.com/RynoCODE/compile-lab/pkgs/container/compile-lab-arm)

> A self-hosted, browser-based code compiler and runner supporting Java, Python, C, C++, JavaScript, and TypeScript. Built with Node.js, Monaco Editor, and Docker.

---

## Features

- **6 Languages** — Java 17, Python 3, C (GCC), C++ (G++), JavaScript (Node.js 20), TypeScript (tsc)
- **Monaco Editor** — VS Code's editor engine with full syntax highlighting per language
- **Persistent workspace** — save your programs to a mounted `workspace/` volume and reopen them later; nested folders keep multi-file projects organised
- **File tree** — browse, create, rename/move, delete, download and upload files without leaving the browser
- **Multi-file projects** — a saved file is compiled *in place*, so it can import / include the files next to it
- **Multi-tab editing** — every open file gets its own editor tab with an unsaved-changes marker
- **Clean workspace** — core dumps from a crashing program are swept away, so a segfault never litters your saved files
- **Unsaved-changes guard** — closing a tab (or the page) with unsaved edits asks to save, discard or cancel first
- **Clipboard buttons** — `Copy` puts the whole file on the clipboard, `Paste` drops the clipboard at the cursor. On a page served over plain HTTP the browser forbids reading the clipboard, so `Paste` opens a small box: paste there with the native `Ctrl+V` and the text lands at the editor's cursor
- **stdin Support** — pipe custom input to your programs
- **Split-panel UI** — resizable editor and output panels
- **Dark / Light theme** — toggle between themes
- **Show Warnings toggle** — for C/C++: enables `-Wall` so compiler warnings are surfaced to the user; the program still compiles and runs (opt-in)
- **Stage-aware output** — badges for Compile Error, Runtime Error, Timeout, and Success
- **Execution timing** — see how long your program ran
- **Keyboard shortcuts** — `Ctrl+Enter` to run, `Ctrl+S` to save, `Ctrl+L` to clear output
- **Security-hardened** — sandboxed Docker container, non-root execution, read-only filesystem

---

## Docker Images

Pre-built Docker images are published to GitHub Container Registry (GHCR) for both architectures:

| Architecture | Image Name | Use Case |
|--------------|------------|----------|
| **AMD64/x86_64** | `ghcr.io/rynocode/compile-lab:latest` | Intel/AMD processors, most cloud VMs |
| **ARM64** | `ghcr.io/rynocode/compile-lab-arm:latest` | Apple Silicon (M1/M2/M3), AWS Graviton, Raspberry Pi |

Both images are built natively (no QEMU emulation) on GitHub Actions, ensuring optimal performance and faster build times.

**Version Tags:**
- `latest` — latest stable release
- `v1.2.3` — specific version tag
- `sha-abc1234` — specific commit SHA

---

## Supported Languages

| Language     | Runtime                 | Compiler / Interpreter        |
|--------------|-------------------------|-------------------------------|
| Java         | Eclipse Temurin 17      | `javac` + `java`              |
| Python 3     | Python 3 (system)       | `python3`                     |
| C            | GCC                     | `gcc` with `-lm`              |
| C++          | G++                     | `g++`                         |
| JavaScript   | Node.js 20              | `node` (interpreted directly) |
| TypeScript   | Node.js 20 + tsc        | `tsc` → `node`                |

---

## Quick Start

### Prerequisites

- [Docker](https://docs.docker.com/get-docker/) and [Docker Compose](https://docs.docker.com/compose/)

### Option 1: Run with Pre-built Docker Images

Pre-built images are available on GitHub Container Registry for both architectures:

**For AMD64/x86_64 systems:**
```bash
docker pull ghcr.io/rynocode/compile-lab:latest
docker run -d -p 3000:3000 --name code-compiler \
  --security-opt=no-new-privileges:true \
  --cap-drop=ALL \
  --read-only \
  --tmpfs /tmp:rw,exec,nosuid,size=100m \
  --memory=512m \
  --cpus=2 \
  ghcr.io/rynocode/compile-lab:latest
```

**For ARM64 systems (e.g., Apple Silicon, AWS Graviton):**
```bash
docker pull ghcr.io/rynocode/compile-lab-arm:latest
docker run -d -p 3000:3000 --name code-compiler \
  --security-opt=no-new-privileges:true \
  --cap-drop=ALL \
  --read-only \
  --tmpfs /tmp:rw,exec,nosuid,size=100m \
  --memory=512m \
  --cpus=2 \
  ghcr.io/rynocode/compile-lab-arm:latest
```

Then open **http://localhost:3000** in your browser.

### Option 2: Build and Run with Docker Compose

```bash
git clone https://github.com/RynoCODE/compile-lab.git
cd compile-lab

docker compose up -d --build
```

Then open **http://localhost:3000** in your browser.

The saved programs live in `./workspace` on the host, which is mounted into
the container at `/app/workspace`. Your code therefore survives container
rebuilds — back it up like any other source tree (it is not tracked by git).

> **One manual step.** The container runs as your host user (uid `1000`) so the
> saved files stay yours. Docker creates a missing bind-mount folder as
> `root`, which the app then cannot write to — so create it yourself first:
>
> ```bash
> mkdir -p workspace && sudo chown -R "$(id -u):$(id -g)" workspace
> ```
>
> Deploying under a different account? Override `DEPLOY_UID` / `DEPLOY_GID`
> (see `deploy/<host>/.env.example`).

### Stop

```bash
docker compose down
```

---

## API

### `POST /api/compile`

Compile and run source code.

**Request body** (JSON):

| Field            | Type    | Required | Limits   | Description                                                              |
|------------------|---------|----------|----------|--------------------------------------------------------------------------|
| `sourceCode`     | string  | yes      | max 50 KB| Source code to compile and run                                           |
| `language`       | string  | no       | —        | `java` \| `python` \| `c` \| `cpp` \| `javascript` \| `typescript` (default: `java`) |
| `stdin`          | string  | no       | max 4 KB | Standard input for the program                                           |
| `strictWarnings` | boolean | no       | —        | When `true` and language is `c` or `cpp`, appends `-Wall` so compiler warnings are shown to the user. The program still compiles and runs; warnings appear in the `error` field alongside any runtime errors. Ignored for all other languages. |

**Response** (JSON):

```json
{
  "success": true,
  "output": "Hello, World!\n",
  "error": "",
  "stage": "execution",
  "executionTime": 312
}
```

| Field           | Description                                                               |
|-----------------|---------------------------------------------------------------------------|
| `success`       | `true` if program ran without error                                       |
| `output`        | stdout from the program                                                   |
| `error`         | Compiler or runtime error message (empty string if none)                  |
| `stage`         | `validation` \| `compilation` \| `execution` \| `timeout` \| `internal`  |
| `executionTime` | Wall-clock time in milliseconds                                           |

**Rate limit:** 15 requests / minute / IP

### `POST /api/compile-file`

Compile and run a file that is already saved in the workspace.

The file is compiled **in place**: the working directory is the directory the file
lives in, so the program can import / include its neighbours (Java helper
classes, C headers, Python modules). Compile artifacts are written to a
throw-away temp directory and removed afterwards, so the workspace never
collects `.class` files or binaries. The language is derived from the file
extension — it cannot be overridden.

**Request body** (JSON):

| Field            | Type    | Required | Limits   | Description                                   |
|------------------|---------|----------|----------|-----------------------------------------------|
| `path`           | string  | yes      | —        | Workspace-relative path, e.g. `src/Main.java` |
| `stdin`          | string  | no       | max 4 KB | Standard input for the program                |
| `strictWarnings` | boolean | no       | —        | Same meaning as in `/api/compile`             |

**Response:** identical to `/api/compile`, plus a `language` field.

**Rate limit:** 15 requests / minute / IP

### `GET /health`

Returns `{ "status": "ok", "timestamp": "..." }` — used by Docker healthcheck.

### `/api/workspace` — the persistent file store

All paths are **workspace-relative** (relative to `WORKSPACE_DIR`). Absolute
paths, `..` segments and symlinks that point outside the workspace are
rejected.

| Method   | Path                | Purpose                                                |
|----------|---------------------|--------------------------------------------------------|
| `GET`    | `/tree?path=dir`    | List the children of a directory (lazy loading)        |
| `GET`    | `/file?path=file`   | Read a text file                                       |
| `PUT`    | `/file`             | Create / overwrite a file — `{ path, content }`        |
| `POST`   | `/dir`              | Create a directory (recursively) — `{ path }`          |
| `POST`   | `/move`             | Rename / move an entry — `{ from, to }`                |
| `DELETE` | `/entry?path=`      | Delete a file, or a directory with `recursive=true`     |
| `GET`    | `/download?path=`   | Download a file as an attachment                       |
| `POST`   | `/upload`           | Upload a file — `{ path, name, contentBase64 }`        |

Single files are limited to 200 KB. Binary files cannot be opened in the
editor, but they can still be uploaded and downloaded.

---

## Architecture

```
compile-lab/
├── Dockerfile                 # Multi-stage build (deps → runtime)
├── docker-compose.yml         # Container config with security hardening
├── workspace/                 # Persistent file store (mounted as a volume)
├── frontend/
│   ├── index.html             # Split-panel UI shell
│   ├── css/style.css          # Styles + themes
│   └── js/
│       ├── workspace.js       # File tree + workspace API client
│       └── app.js             # Monaco editor + tabs + language switching
└── backend/
    ├── package.json
    └── src/
        ├── server.js          # Express app (helmet, CORS, static serving)
        ├── compiler.js        # Core compile/run engine (all 6 languages)
        ├── workspace.js       # Persistent file store + path security gates
        └── routes/
            ├── compile.js     # POST /api/compile (rate limiting, validation)
            ├── compileFile.js # POST /api/compile-file (run a saved file)
            └── workspace.js   # /api/workspace/* (CRUD, upload, download)
```

### Two ways to run code

| Mode            | Trigger                        | Working directory        | Artifacts            | Cached |
|-----------------|--------------------------------|--------------------------|----------------------|--------|
| **Scratch**     | an unsaved editor buffer       | a throw-away `/tmp` dir  | in `/tmp`, deleted    | yes    |
| **File**        | a file saved in the workspace  | the file's own directory | in `/tmp`, deleted    | no     |

Scratch mode is the classic "type and hit Run" flow and behaves exactly as
before. File mode is what makes multi-file projects work: the program runs
with the directory it lives in as its working directory, so it can
`import` / `#include` the files next to it. In both modes the compiler
artifacts are written to a temporary directory and deleted afterwards — the
workspace only ever contains your own source files.

### How It Works

1. The frontend sends a `POST /api/compile` request with `sourceCode`, `language`, optional `stdin`, and optional `strictWarnings`.
2. The backend creates a UUID-namespaced temp directory under `/tmp`, writes the source file, and spawns the appropriate process.
3. **Execution pipelines by language:**
   - **Java** — `javac <ClassName>.java` → `java -cp <dir> -Xmx256m -Xss512k <ClassName>`
   - **Python** — `python3 program.py` (interpreted; syntax errors surface at runtime)
   - **C** — `gcc program.c -o program -lm` → `./program`
   - **C++** — `g++ program.cpp -o program` → `./program`
   - **JavaScript** — `node program.js` (interpreted; syntax errors surface at runtime)
   - **TypeScript** — `tsc --strict --target ES2020 --module commonjs program.ts` → `node program.js`
4. Output is streamed and capped at **100 KB**. Processes that exceed the limit are killed.
5. A **5-second execution timeout** (SIGKILL) and a **10-second compile timeout** protect the host from runaway code.
6. The temp directory is always cleaned up in a `finally` block.

---

## Security

| Measure                     | Detail                                                       |
|-----------------------------|--------------------------------------------------------------|
| Non-root user               | Container runs as `appuser` (UID 1001)                       |
| No privilege escalation     | `no-new-privileges: true`                                    |
| All capabilities dropped    | `cap_drop: ALL`                                              |
| Read-only root filesystem   | Only `/tmp` (RAM-backed tmpfs) and the `/app/workspace` volume are writable |
| No shell injection          | All `spawn()` calls use `shell: false`                       |
| Minimal process environment | Only `PATH` is passed to child processes                     |
| Output flood protection     | 100 KB cap; process killed on excess                         |
| Workspace path isolation    | Absolute paths, `..` segments and symlinks leaving the workspace are rejected; the workspace root cannot be deleted |
| Rate limiting               | 15 compile requests / minute / IP                            |
| Input size limits           | Source ≤ 50 KB, stdin ≤ 4 KB, body ≤ 256 KB, workspace file ≤ 200 KB |
| JVM memory limits           | `-Xmx256m` (heap), `-Xss512k` (stack)                        |
| Container resource limits   | 2 vCPU max, 512 MB RAM max                                   |

---

## Development

### Run the backend locally (without Docker)

```bash
cd backend
npm install
npm run dev        # starts with nodemon (auto-reload)
```

The server listens on `http://localhost:3000`. The frontend is served as static files from the same server.

> **Note:** TypeScript unit and integration tests call `tsc` as a subprocess. Ensure `tsc` is on your system PATH before running tests: `npm install -g typescript`.

### Running Tests

```bash
cd backend

npm test                 # all tests (40 unit + integration tests)
npm run test:unit        # unit tests only (compiler.js directly, tests 1–40)
npm run test:integration # integration tests (HTTP via supertest)
npm run test:coverage    # with coverage report
```

Tests cover all 6 languages including:
- Hello World execution, syntax/compile errors, runtime errors, infinite loop timeouts
- stdin reading for Java, Python, C, C++
- TypeScript type error detection at the `compilation` stage
- JavaScript syntax error detection at the `execution` stage
- `strictWarnings` opt-in for C and C++ (tests 35–40)
- Output flood protection, path-leak prevention, and rate limiting

---

## Configuration

Environment variables (set in `docker-compose.yml` or a `.env` file):

| Variable      | Default       | Description                   |
|---------------|---------------|-------------------------------|
| `PORT`        | `3000`        | Port the server listens on    |
| `NODE_ENV`    | `production`  | Node.js environment           |
| `CORS_ORIGIN` | `*`           | Allowed CORS origin(s)        |
| `WORKSPACE_DIR` | `/app/workspace` (container) · `<repo>/workspace` (local) | Root directory of the persistent file store |

---

## Docker Tips

```bash
# Pull the latest pre-built image (AMD64)
docker pull ghcr.io/rynocode/compile-lab:latest

# Pull the latest pre-built image (ARM64)
docker pull ghcr.io/rynocode/compile-lab-arm:latest

# Rebuild after code changes
docker compose down && docker compose up -d --build

# View server logs
docker logs code-compiler --tail 50 -f

# Verify tsc is available in the container
docker exec code-compiler tsc --version

# Verify /tmp is mounted with exec flag (required for C/C++)
docker exec code-compiler mount | grep /tmp

# Check container resource usage
docker stats code-compiler
```

> **Note on tmpfs:** Docker mounts tmpfs with `noexec` by default. The `exec` flag is explicitly set in `docker-compose.yml` so that C/C++ binaries compiled into `/tmp` can be executed. JavaScript and TypeScript execution is unaffected since `node` itself is a system binary — only the source/output files live in `/tmp`.

---

## Browser Support

Any modern browser (Chrome, Firefox, Edge, Safari). The UI is responsive and stacks vertically on screens narrower than 700 px.

---

## License

MIT
