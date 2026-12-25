# CLAUDE.md —— compile-lab（在线多语言编译器）项目指引

> 工作区层的通用规矩（测试策略、任务总结格式、同步脚本…）见
> [`/home/cdev/workspace/CLAUDE.md`](/home/cdev/workspace/CLAUDE.md)（自动加载）。
> 本文件只讲**这个项目**特有的东西。

## 这是什么

浏览器里的**多语言在线编译器 / 运行器**：支持 Java 17 · Python 3 · C(GCC) · C++(G++) ·
JavaScript(Node 20) · TypeScript(tsc)，后端 Node.js/Express，前端 Monaco Editor（原生
HTML/CSS/JS，无构建步骤），执行跑在沙箱化的临时目录里。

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
  src/routes/compile.js   /api/compile 路由
  tests/unit/compiler.test.js   单元用例
  tests/integration/api.test.js 接口用例
  jest.config.js    testTimeout 30s / coverage 收集 src/**
frontend/         静态页（index.html + js/app.js + css/style.css），无构建
Dockerfile / docker-compose.yml   容器化（镜像 ghcr.io/rynocode/compile-lab）
.github/workflows/  unit-tests / integration-tests / security-scan / docker-publish
```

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
| `npm test`                                   | **全量**（unit+integration）| ⛔ 全量 |

⚠️ 工作区规矩：**只跑与本次改动相关的定向子集**；`npm test` 属全量套件，
需显式加 `ALLOW_FULL_TESTS=1` 才放行（`.claude/hooks/guard-full-tests.sh` 会拦截）。

## 改动时的注意点

- ⚠️ `compiler.js` 里**所有语言共用一条管线**，改一处会波及六种语言 ⇒ 改完至少
  跑一遍 `npm run test:unit`（`tests/unit/compiler.test.js` 覆盖多语言）。
- ⚠️ **安全相关的约束不要放宽**：spawn 一律 `shell:false`、JVM `-Xmx256m/-Xss512k`、
  输出上限 100 KB、临时目录 UUID 隔离、编译 10 s / 运行 5 s 超时 SIGKILL。
  改这里要同步看 `tests/unit/compiler.test.js` 里的断言。
- 前端是**原生 JS**，没有构建/类型检查步骤 ⇒ 改完只能靠手点页面 + `npm run test:integration`。

## 任务总结

> 📌 **任务总结的格式与口径只在一处**：工作区层 [`/home/cdev/workspace/CLAUDE.md`](/home/cdev/workspace/CLAUDE.md)（Claude Code 自动加载 cwd 往上的 `CLAUDE.md`）—— 子项目不复制正文。
