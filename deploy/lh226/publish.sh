#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# publish.sh —— 开发机侧「一条命令」发布到 lh226
#
# 服务器拉不到 Gitee 源码（仓库需鉴权）⇒ 源码只能由开发机 tar+scp 传过去；
# 传过去之后才轮到服务器上的 deploy.sh 干活（构建 / 切换 / 健康检查）。
# 本脚本把这两步串起来：
#
#   1. 打包源码（排除 node_modules / .git / workspace）
#   2. scp 到 lh226
#   3. 解包到 ~/complab/src，并同步 compose 与部署脚本（仓库根那份是唯一真相源）
#   4. 在服务器上执行 ~/complab/deploy/lh226/deploy.sh
#
# 用法（在仓库根或任意目录均可）：
#   bash deploy/lh226/publish.sh              # 打包 + 传输 + 重新构建 + 切换
#   bash deploy/lh226/publish.sh --no-build   # 只切换，复用已有镜像
#   bash deploy/lh226/publish.sh --status     # 只看状态
#   bash deploy/lh226/publish.sh --rollback   # 回滚到源项目镜像
#   bash deploy/lh226/publish.sh --dry-run    # 只打包并打印将要执行的命令，不动服务器
#
# 环境变量：
#   DEPLOY_HOST=lh226            目标主机（ssh 别名或 user@host）
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

HOST="${DEPLOY_HOST:-lh226}"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REMOTE_TARBALL="/tmp/compile-lab-src.tar.gz"

DRY_RUN=0
ARGS=()
for arg in "$@"; do
  if [[ "${arg}" == "--dry-run" ]]; then
    DRY_RUN=1
  else
    ARGS+=("${arg}")
  fi
done

TARBALL="$(mktemp /tmp/compile-lab-src.XXXXXX.tar.gz)"
trap 'rm -f "${TARBALL}"' EXIT

log() { echo "[$(date '+%F %T')] $*"; }
die() { log "✗ $*"; exit 1; }

[[ -f "${REPO_DIR}/Dockerfile" && -f "${REPO_DIR}/frontend/index.html" ]] \
  || die "请在 compile-lab 仓库里运行本脚本（找不到 ${REPO_DIR}/Dockerfile）"

# ── 1. 打包 ───────────────────────────────────────────────────────────────────
log "1/4 打包源码 → ${TARBALL}"
tar czf "${TARBALL}" -C "${REPO_DIR}" \
    --exclude='node_modules' --exclude='.git' --exclude='workspace' .

# ── 2. 传输 ───────────────────────────────────────────────────────────────────
log "2/4 传输到 ${HOST}"
if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "  [dry-run] scp ${TARBALL} ${HOST}:${REMOTE_TARBALL}"
else
  scp -q "${TARBALL}" "${HOST}:${REMOTE_TARBALL}"
fi

# ── 3. 解包 + 同步 compose / 部署脚本 ────────────────────────────────────────
log "3/4 解包 + 同步 compose / 部署脚本"
if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "  [dry-run] ssh ${HOST} '解包到 ~/complab/src + 同步 compose 与 deploy/lh226/*'"
else
  ssh "${HOST}" 'set -e
    rm -rf ~/complab/src && mkdir -p ~/complab/src
    tar xzf /tmp/compile-lab-src.tar.gz -C ~/complab/src
    cp ~/complab/src/docker-compose.yml ~/complab/docker-compose.yml
    mkdir -p ~/complab/deploy/lh226
    cp ~/complab/src/deploy/lh226/deploy.sh \
       ~/complab/src/deploy/lh226/DEPLOY.md \
       ~/complab/src/deploy/lh226/.env.example \
       ~/complab/deploy/lh226/
    chmod +x ~/complab/deploy/lh226/deploy.sh
    echo "  同步完成"'
fi

# ── 4. 服务器上构建 + 切换 ───────────────────────────────────────────────────
log "4/4 服务器上构建 + 切换（构建期间旧容器继续服务，零停机）"
REMOTE_ARGS=""
if [[ ${#ARGS[@]} -gt 0 ]]; then
  REMOTE_ARGS="$(printf '%q ' "${ARGS[@]}")"
fi
if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "  [dry-run] ssh ${HOST} 'cd ~/complab/deploy/lh226 && ./deploy.sh ${REMOTE_ARGS}'"
else
  ssh "${HOST}" "cd ~/complab/deploy/lh226 && ./deploy.sh ${REMOTE_ARGS}"
fi

log "完成。验证：curl -s http://192.144.254.226:3000/ | grep -c paste-target"
