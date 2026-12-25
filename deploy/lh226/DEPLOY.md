# lh226 —— compile-lab 部署说明

> 目标：把**源项目镜像**（`ghcr.io/rynocode/compile-lab:latest`，无工作区功能）
> 换成**本项目自建镜像**（有工作区持久化 + 文件树 + 就地编译）。
>
> 部署时间：2026-12-25 ｜ 公网入口 `http://192.144.254.226:3000/`

## 一、目录布局（服务器 `~/complab/`）

```
~/complab/
├── docker-compose.yml      ← 仓库根那份（唯一真相源），此处只是拷贝
├── .env                    ← 本机实际值（不入库；模板见 deploy/lh226/.env.example）
├── src/                    ← 项目源码（开发机 tar+scp 传过来）
├── workspace/              ← ⭐ 用户保存的源码（属主 = 部署用户 1000）
└── deploy/lh226/
    ├── deploy.sh           ← 部署脚本
    ├── DEPLOY.md           ← 本文件
    └── .env                ← 本机实际值（不入库）
```

| 项 | 值 |
|---|---|
| 容器名 | `code-compiler` |
| 镜像 | `compile-lab:workspace-2026-12-25`（本地构建，不进仓库） |
| 容器进程 uid | `1000:1000`（= 宿主部署用户 lighthouse） |
| 端口 | `3000:3000` |
| 工作区卷 | `./workspace` ↔ `/app/workspace` |
| 环境变量 | `NODE_ENV=production`、`PORT=3000`、`CORS_ORIGIN=*`、`WORKSPACE_DIR=/app/workspace`、`HOME=/tmp` |

安全加固：`user=1000:1000`、`no-new-privileges`、`cap_drop: ALL`、`read_only: true`、
`/tmp` tmpfs(256M)、`deploy.resources.limits`（2 CPU / 512M）、`restart` 由 compose 默认策略接管。

## 二、为什么容器跑 1000 而不是镜像里的 1001

镜像内部的 `appuser` 是 **1001**（上游 Dockerfile 的惯例：`groupadd --gid 1001` +
`useradd --uid 1001`，为的是换 base 镜像时不撞 uid 1000 —— node/ubuntu 系 base 镜像
普遍占着 1000）。**这个 1001 跟宿主无关**，镜像并不知道宿主用户是谁。

容器与宿主**只有一个交汇点：bind mount 的工作区目录**。所以让进程直接用宿主的 uid：

- 用户保存的文件属主 = 部署用户 ⇒ 宿主 `cat`/`vim`/`rm` 直接可用，备份方便；
- 不需要 `sudo chown` 工作区。

```yaml
user: "${DEPLOY_UID:-1000}:${DEPLOY_GID:-1000}"
```

换机器部署时改 `DEPLOY_UID/DEPLOY_GID` 即可（一般在 `deploy/<host>/.env` 里）。

⚠️ `HOME=/tmp` 的原因：uid 1000 不在镜像的 `/etc/passwd` 里，Docker 会把 HOME 兜底成
`/`，而 rootfs 只读 ⇒ 指向 tmpfs，避免个别工具写 HOME 失败。

⚠️ 代价：用户代码的落地身份与宿主账号相同（lh226 的 lighthouse 在 docker 组里）。
当前容器没挂 docker socket、rootfs 只读、无额外 capability，逃逸路径有限；
若后续开放更多挂载/端口，需重新评估。

## 三、日常部署

```bash
cd ~/complab/deploy/lh226
./deploy.sh              # 重新构建 + 切换 + 健康检查
./deploy.sh --no-build   # 只切换（复用已有镜像）
./deploy.sh --status     # 只看状态
./deploy.sh --rollback   # 回滚到源项目镜像
```

`deploy.sh` 会自动：校验 `src/` 完整 → 校正工作区属主为 `DEPLOY_UID` →
`docker compose build`（**构建期间旧容器继续服务，零停机**）→ `up -d` → 等健康 →
确认 `/health`、`/js/workspace.js`（新前端）、`/api/workspace/tree`（新后端）。

### 更新代码的标准动作（在开发机上）

**一条命令**（推荐）—— `publish.sh` 把「打包 → 传输 → 解包 → 同步 compose/部署脚本 →
服务器上 deploy.sh」串成一步：

```bash
bash deploy/lh226/publish.sh              # 打包 + 传输 + 重新构建 + 切换
bash deploy/lh226/publish.sh --no-build   # 只切换，复用已有镜像
bash deploy/lh226/publish.sh --status     # 只看状态
bash deploy/lh226/publish.sh --rollback   # 回滚到源项目镜像
bash deploy/lh226/publish.sh --dry-run    # 只打印将要执行的命令，不动服务器
```

目标主机默认取 ssh 别名 `lh226`（可用 `DEPLOY_HOST=xxx` 覆盖）。

**手工三步**（等价，脚本不可用时的退路）：

```bash
# 1. 打包源码（排除 node_modules/.git/workspace）
tar czf /tmp/compile-lab-src.tar.gz -C /home/cdev/workspace/compile-lab \
    --exclude='node_modules' --exclude='.git' --exclude='workspace' .

# 2. 传过去并解包
scp /tmp/compile-lab-src.tar.gz lh226:/tmp/
ssh lh226 'rm -rf ~/complab/src && mkdir -p ~/complab/src && \
           tar xzf /tmp/compile-lab-src.tar.gz -C ~/complab/src'

# 3. 服务器上重新部署
ssh lh226 'cd ~/complab/deploy/lh226 && ./deploy.sh'
```

> ⚠️ 服务器**拉不到 Gitee 源码**（仓库需鉴权），源码只能由开发机传。
> 完整构建需下载 ~1.5 GB（temurin JDK + apt + npm），服务器上约 3~5 分钟；
> 之后走 BuildKit 缓存，几秒完成。

### 服务器上的 compose 怎么跟仓库保持一致

服务器上的 `~/complab/docker-compose.yml` 是**仓库根那份的拷贝**（`scp` 过去）。
改了仓库的 compose 后：

```bash
scp /home/cdev/workspace/compile-lab/docker-compose.yml lh226:~/complab/
scp /home/cdev/workspace/compile-lab/deploy/lh226/{deploy.sh,DEPLOY.md,.env.example} \
    lh226:~/complab/deploy/lh226/
```

`deploy/lh226/.env`（本机值）**不入库**，在服务器上手工维护。

## 四、回滚

```bash
cd ~/complab/deploy/lh226 && ./deploy.sh --rollback
```

回滚把 `IMAGE_TAG` 改回 `ghcr.io/rynocode/compile-lab:latest`（**该镜像仍在服务器本地**，
不需要重新拉取），并用 `up -d --no-build` 跳过重建。回滚后**工作区功能消失**
（源项目没有这套代码），但 `~/complab/workspace/` 里的文件不会丢。
恢复：`cp .env.before-rollback .env`。

## 五、验证到哪一步为止

按用户要求，**只确认版本上线，不做功能测试**。已确认：

- 容器 `code-compiler` 状态 `healthy`
- `GET /health` → `{"status":"ok"}`
- `GET /js/workspace.js` → **200**（新前端已上线）
- `GET /api/workspace/tree` → **200**（新后端路由已上线）
- 容器进程身份 `uid=1000 gid=1000 groups=1000`、`HOME=/tmp`
- 卷与权限：经 API 存的文件在宿主目录可见且属主为部署用户；宿主免 sudo 直接追加成功
- 文件模式运行：`POST /api/compile-file` 对 `.py` / `.c` 均返回 `success:true`

编译/运行等**功能测试由用户自己做**。

## 六、已知事项

- 工作区是**共享单目录**（无账号体系）⇒ 任何能访问 3000 端口的人都能读写他人文件。
  上公网前建议加反代鉴权。
- 编译产物（`.class` / 二进制）一律写临时目录，不会污染 `~/complab/workspace/`。
