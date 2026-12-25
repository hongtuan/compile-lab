# CLAUDE.md —— compile-lab（在线多语言编译器）项目指引

> 工作区层的通用规矩（测试策略、任务总结格式、同步脚本…）见
> [`/home/cdev/workspace/CLAUDE.md`](/home/cdev/workspace/CLAUDE.md)（自动加载）。
> 本文件只讲**这个项目**特有的东西。

## 这是什么

浏览器里的**多语言在线编译器 / 运行器**：支持 Java 17 · Python 3 · C(GCC) · C++(G++) ·
JavaScript(Node 20) · TypeScript(tsc)，后端 Node.js/Express，前端 Monaco Editor（原生
HTML/CSS/JS，无构建步骤），执行跑在沙箱化的临时目录里；**代码可存进容器内挂载的
`workspace` 目录**（文件树 + 多标签页编辑 + 就地编译，支持多文件工程）。

- **三个远程（双远程 + 源项目）**（2026-12-25 定的）：

  | 远程       | 地址                                            | 用途                     |
  | ---------- | ----------------------------------------------- | ------------------------ |
  | `origin`   | `git@gitee.com:hongtuan/compile-lab.git`         | **主库**（推这边）       |
  | `github`   | `git@github.com:hongtuan/compile-lab.git`        | **镜像**（推这边）       |
  | `upstream` | `https://github.com/RynoCODE/compile-lab.git`     | 源项目（**只拉不推**）   |

  ⇒ 用工作区层的**双远程版**脚本（`push_src.sh` / `pull_src.sh`，与工作区根同源）：
  `origin` = Gitee 主库，`github` = GitHub 镜像，只有 `origin` 带 `-u`（upstream 永远跟 Gitee 主库）。

- 默认分支 `main`；日常开发分支 `claudeDev`（与其它子项目同名同策略，**两个远程都要有**）。

## 目录结构

```
backend/          Node.js/Express 服务
  src/server.js     HTTP 服务（PORT 默认 3000，监听 0.0.0.0）
  src/compiler.js   多语言编译 + 执行引擎（spawn, shell:false）
  src/workspace.js  持久化文件层 + 路径安全闸门
  src/routes/compile.js      /api/compile（临时目录模式）
  src/routes/compileFile.js  /api/compile-file（就地编译已保存文件）
  src/routes/workspace.js    /api/workspace/*（CRUD / 上传 / 下载）
  tests/unit/compiler.test.js       单元用例（含文件模式）
  tests/unit/workspace.test.js      路径安全 + 文件操作单元用例
  tests/integration/api.test.js     接口用例
  tests/integration/workspace-api.test.js  工作区接口用例
  jest.config.js    testTimeout 30s / coverage 收集 src/**
frontend/         静态页，无构建
  index.html        UI 外壳（左侧文件栏 + 标签页栏）
  js/workspace.js   文件树 + 工作区 API 客户端
  js/app.js         Monaco 编辑器 + 多标签页 + 语言切换
  css/style.css     样式 + 主题
workspace/        持久化工作区（本地开发用；容器里是挂载卷）
Dockerfile / docker-compose.yml   容器化（镜像 ghcr.io/rynocode/compile-lab）
deploy/lh226/     lh226 服务器的部署脚本 + 文档 + .env 模板
.github/workflows/  unit-tests / integration-tests / security-scan / docker-publish
```

## 工作区（代码持久化）

`WORKSPACE_DIR` 指向工作区根目录（容器内 `/app/workspace`，本地默认 `<repo>/workspace`）。
**所有用户代码都落在这里**，容器里通过卷映射到宿主机 ⇒ 重建容器不丢代码。

| 端点                              | 作用                                   |
| --------------------------------- | -------------------------------------- |
| `GET  /api/workspace/tree?path=`  | 列目录（前端懒加载）                   |
| `GET  /api/workspace/file?path=`  | 读文本文件                             |
| `PUT  /api/workspace/file`        | 存文件 `{path, content}`（自动建父目录）|
| `POST /api/workspace/dir`         | 建目录 `{path}`（递归）                 |
| `POST /api/workspace/move`        | 重命名/移动 `{from, to}`               |
| `DELETE /api/workspace/entry?path=` | 删除（目录需 `recursive=true`）      |
| `GET  /api/workspace/download?path=` | 下载                                |
| `POST /api/workspace/upload`      | 上传 `{path, name, contentBase64}`     |
| `POST /api/compile-file`          | 运行**已保存**的文件（就地编译）       |

**两种运行模式**（`compiler.js` 同一套管线，两个入口）：

| 模式     | 触发                  | 工作目录             | 产物            | 缓存 |
| -------- | --------------------- | -------------------- | --------------- | ---- |
| 临时模式 | 编辑器里没保存的草稿  | `/tmp` 临时目录      | 临时目录，用完删 | 有   |
| 文件模式 | 工作区里保存过的文件  | **文件所在目录**     | 临时目录，用完删 | 无   |

文件模式 ⇒ 程序可以 `import` / `#include` 同目录的其它文件（多文件工程）；
产物**永远**写临时目录 ⇒ 工作区里不会留下 `.class` / 二进制。

⚠️ **路径安全四道闸门**（`src/workspace.js` 的 `resolveSafe` / `assertRealPathInside`）：
绝对路径、`..` 段、空字节一律拒绝 ⇒ 解析后必须仍在根目录内 ⇒ 对最近存在的
祖先 `realpath` 再验一次（挡符号链接逃逸）⇒ 单文件 ≤ 200 KB。
**根目录不可删**；写文件是原子的（临时文件 + rename）。

⚠️ 六语言共用一条管线（`runPipeline`），改 `compiler.js` 会波及全部语言 ⇒
改完必须跑 `npm run test:unit`。文件模式**不走缓存**（同目录其它文件变了输出也会变）。

## 部署（compose + deploy/lh226/）

`docker-compose.yml` 是**唯一**的 compose 定义，宿主差异全走环境变量插值：

| 变量 | 默认 | 含义 |
|---|---|---|
| `DEPLOY_UID` / `DEPLOY_GID` | `1000` / `1000` | **容器进程身份** = 宿主部署用户 |
| `IMAGE_TAG` | `compile-lab:latest` | 运行的镜像标签（换标签=换版本，便于回滚） |
| `BUILD_CONTEXT` | `.` | 构建上下文（服务器上是 `./src`） |
| `WORKSPACE_HOST_DIR` | `./workspace` | 宿主侧工作区目录 |

⚠️ **`user:` 这一行不能删**。容器与宿主只在「工作区目录」这一个点相遇；
镜像内部的 `appuser` 是 1001（上游惯例，与宿主无关），若容器还用 1001 而宿主目录
属 1000 ⇒ **appuser 写不进去**（Permission denied）。让进程用宿主 uid 就没这问题，
且用户保存的文件天然属宿主用户。Docker 自动创建缺失的挂载目录时属主是 root ⇒
首次部署要 `mkdir -p workspace && sudo chown -R "$(id -u):$(id -g)" workspace`。

`deploy/lh226/` 里是 lh226 的部署资产：
- `deploy.sh` —— 构建 / 切换 / `--status` / `--rollback`；**构建期间旧容器继续服务（零停机）**
- `publish.sh` —— **开发机侧一条命令发布**（打包 → scp → 解包 → 同步 compose/部署脚本 → 跑服务器上的 `deploy.sh`）；`--dry-run` 只打印命令
- `DEPLOY.md` —— 部署说明（布局、uid 由来、更新步骤、回滚、验证边界）
- `.env.example` —— 本机实际值的模板（`.env` **不入库**，见 `.gitignore`）

⚠️ 服务器**拉不到 Gitee 源码**（仓库需鉴权）⇒ 源码由开发机 `tar+scp` 传过去。
⚠️ 改服务名会让旧容器变 orphan 并与新容器抢 `container_name` ⇒ `deploy.sh`
已加前置冲突清理，别手工 `docker compose up` 绕过它。

## 本机现状与环境

- ⚠️ **`backend/node_modules` 还没装**（本仓刚 clone）⇒ 跑测试/起服务前先：

  ```bash
  cd /home/cdev/workspace/compile-lab/backend
  npm install        # 或 npm ci（package-lock.json 在）
  ```

- **端口**：`PORT` 环境变量，默认 **3000**（`server.js`）。与工作区其它项目不冲突
  （前后端 8001/8848、掼蛋 8000）。
- **起服务**：`npm start`（或 `npm run dev` 走 nodemon）；静态页由后端或
  `frontend/index.html` 直接开都行。
- ⚠️ **编译执行依赖宿主有对应工具链**：`gcc` / `g++` / `javac` / `python3` / `node` / `tsc`。
  缺哪个语言就只是那个语言不可用，**不影响其它语言**；要六种齐全用
  `docker compose up`（镜像里已装全）。
- ⚠️ `compile-lab/.gitignore` **忽略 `.vscode/`** ⇒ 项目级 VSCode 配置不入库（改在
  仓内也别指望被提交）。

## 测试策略（**定向子集**，别跑全量）

| 命令                                        | 范围                      | 判定   |
| ------------------------------------------- | ------------------------- | ------ |
| `npm run test:unit`                          | `tests/unit`              | 定向 ✅ |
| `npm run test:integration`                   | `tests/integration`       | 定向 ✅ |
| `npx jest tests/unit/compiler.test.js`       | 点名文件                  | 定向 ✅ |
| `npx jest tests/unit/workspace.test.js`      | 点名文件                  | 定向 ✅ |
| `npx jest tests/integration/workspace-api.test.js` | 点名文件             | 定向 ✅ |
| `npm test`                                   | **全量**（unit+integration）| ⛔ 全量 |

⚠️ 工作区规矩：**只跑与本次改动相关的定向子集**；`npm test` 属全量套件，
需显式加 `ALLOW_FULL_TESTS=1` 才放行（`.claude/hooks/guard-full-tests.sh` 会拦截）。

## 改动时的注意点

- ⚠️ `compiler.js` 里**所有语言共用一条管线**，改一处会波及六种语言 ⇒ 改完至少
  跑一遍 `npm run test:unit`（`tests/unit/compiler.test.js` 覆盖多语言）。
- ⚠️ **安全相关的约束不要放宽**：spawn 一律 `shell:false`、JVM `-Xmx256m/-Xss512k`、
  输出上限 100 KB、临时目录 UUID 隔离、编译 10 s / 运行 5 s 超时 SIGKILL。
  改这里要同步看 `tests/unit/compiler.test.js` 里的断言。
- ⚠️ **工作区的路径闸门不要放宽**：`resolveSafe` / `assertRealPathInside` 是
  防目录穿越与符号链接逃逸的唯一防线 ⇒ 改 `src/workspace.js` 必须跑
  `npx jest tests/unit/workspace.test.js`。
- ⚠️ **用户的崩溃不许污染工作区**：文件模式下子进程的 cwd = 源文件所在目录
  （就是 workspace），用户程序段错误 ⇒ 内核把 `core.<pid>` 写进用户的目录。
  两道防线：`docker-compose.yml` 的 `ulimits.core = 0`（容器级，禁止转储）+
  `compiler.js` 的 `cleanupCoreDumps()`（兜底扫掉本次运行产生的 core）。
  ⚠️ 别把 `ulimits` 从 compose 里删了 —— 只剩代码兜底时，非 compose 部署
  （裸 `docker run`、本地开发）仍会漏。
- ⚠️ **中文文件名 / 输入法**：改名弹窗里 `Enter` 会**同时**被 IME 用来确认候选词
  ⇒ 组合期间提交会读到旧值（改错名字）。`workspace.js` 的 `promptModal` 与
  `app.js` 的 `confirmModal` 都已挡掉 `e.isComposing`；新增弹窗要照抄。
- ⚠️ 前端是**原生 JS**，没有构建/类型检查步骤 ⇒ 改完只能靠手点页面 +
  `npm run test:integration`。（本机有 Chromium，可用 CDP 无头跑一遍真实交互。）

## 任务总结

> 📌 **任务总结的格式与口径只在一处**：工作区层 [`/home/cdev/workspace/CLAUDE.md`](/home/cdev/workspace/CLAUDE.md)（Claude Code 自动加载 cwd 往上的 `CLAUDE.md`）—— 子项目不复制正文。
