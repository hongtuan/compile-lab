#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# complab 部署脚本 —— 从本地源码重新构建并切换 compile-lab 容器
#
# 目录约定（本脚本在 deploy/lh226/ 下，向上两级就是 compose 文件所在目录）：
#   <APP_DIR>/docker-compose.yml     ← 仓库根那份（唯一真相源）
#   <APP_DIR>/src/                    ← 项目源码
#   <APP_DIR>/workspace/              ← 用户保存的源码
#   <SCRIPT_DIR>/.env                 ← 本机实际值（不入库）
#
# 用法：
#   ./deploy.sh              # 重新构建 + 切换 + 健康检查
#   ./deploy.sh --no-build   # 只切换（复用已有镜像）
#   ./deploy.sh --rollback   # 回滚到源项目镜像 ghcr.io/rynocode/compile-lab:latest
#   ./deploy.sh --status     # 只看状态，不改动
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${APP_DIR}/docker-compose.yml"
ENV_FILE="${SCRIPT_DIR}/.env"

cd "${APP_DIR}"

log() { echo "[$(date '+%F %T')] $*"; }
die() { log "✗ $*"; exit 1; }

[[ -f "${COMPOSE_FILE}" ]] || die "找不到 compose 文件：${COMPOSE_FILE}"

# ── 组装 compose 命令（.env 存在就带上）──────────────────────────────────────
compose() {
  if [[ -f "${ENV_FILE}" ]]; then
    docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" "$@"
  else
    docker compose -f "${COMPOSE_FILE}" "$@"
  fi
}

# ── 读取本机配置 ─────────────────────────────────────────────────────────────
env_value() {  # env_value KEY [default]
  local key="$1" def="${2:-}" val=""
  if [[ -f "${ENV_FILE}" ]]; then
    val=$(grep -E "^${key}=" "${ENV_FILE}" | tail -1 | cut -d= -f2- | tr -d '"'"'"' \r')
  fi
  echo "${val:-$def}"
}

DEPLOY_UID="$(env_value DEPLOY_UID "$(id -u)")"
DEPLOY_GID="$(env_value DEPLOY_GID "$(id -g)")"
IMAGE_TAG="$(env_value IMAGE_TAG "compile-lab:latest")"
BUILD_CONTEXT="$(env_value BUILD_CONTEXT ".")"
BACKUP_IMAGE="ghcr.io/rynocode/compile-lab:latest"

# ── 状态 ─────────────────────────────────────────────────────────────────────
if [[ "${1:-}" == "--status" ]]; then
  compose ps
  echo
  echo "compose : ${COMPOSE_FILE}"
  echo "env     : ${ENV_FILE} $([[ -f "${ENV_FILE}" ]] && echo '（存在）' || echo '（不存在，用默认值）')"
  echo "uid     : ${DEPLOY_UID}:${DEPLOY_GID}"
  echo "image   : ${IMAGE_TAG}"
  echo "context : ${BUILD_CONTEXT}"
  exit 0
fi

# ── 回滚：换回源项目镜像 ─────────────────────────────────────────────────────
if [[ "${1:-}" == "--rollback" ]]; then
  log "回滚到源项目镜像 ${BACKUP_IMAGE}"
  if [[ -f "${ENV_FILE}" ]]; then
    cp -a "${ENV_FILE}" "${ENV_FILE}.before-rollback"
    sed -i "s#^IMAGE_TAG=.*#IMAGE_TAG=${BACKUP_IMAGE}#" "${ENV_FILE}"
  else
    log "⚠ 没有 ${ENV_FILE}，临时用环境变量覆盖 IMAGE_TAG"
    export IMAGE_TAG="${BACKUP_IMAGE}"
  fi
  # 源项目镜像已在服务器本地，无需重建
  compose up -d --no-build --remove-orphans
  compose ps
  log "回滚完成。恢复：cp ${ENV_FILE}.before-rollback ${ENV_FILE}"
  exit 0
fi

# ── 1. 确认源码在位 ─────────────────────────────────────────────────────────
if [[ ! -f "${APP_DIR}/src/Dockerfile" || ! -f "${APP_DIR}/src/backend/src/workspace.js" ]]; then
  die "src/ 里没有完整源码（需要 src/Dockerfile 与 src/backend/src/workspace.js）
  先从开发机传源码过来：
    tar czf /tmp/compile-lab-src.tar.gz -C <repo> --exclude=node_modules --exclude=.git --exclude=workspace .
    scp /tmp/compile-lab-src.tar.gz lh226:/tmp/
    ssh lh226 'rm -rf ~/complab/src && mkdir -p ~/complab/src && tar xzf /tmp/compile-lab-src.tar.gz -C ~/complab/src'"
fi

# ── 2. 权限：工作区属主必须与容器进程 uid 一致 ──────────────────────────────
WS_DIR="${APP_DIR}/workspace"
if [[ -d "${WS_DIR}" && "$(stat -c %u "${WS_DIR}")" != "${DEPLOY_UID}" ]]; then
  log "修正工作区属主 → ${DEPLOY_UID}:${DEPLOY_GID}"
  sudo chown -R "${DEPLOY_UID}:${DEPLOY_GID}" "${WS_DIR}"
  sudo chmod 775 "${WS_DIR}"
fi

# ── 3. 构建（旧容器继续服务 ⇒ 零停机）────────────────────────────────────────
if [[ "${1:-}" != "--no-build" ]]; then
  log "构建镜像 ${IMAGE_TAG}（构建期间旧容器继续服务）"
  compose build
  log "构建完成"
fi

# ── 4. 切换容器 ─────────────────────────────────────────────────────────────
log "切换容器到 ${IMAGE_TAG}"

# 前置冲突清理：compose 认容器靠 (project, service) 标签，而容器名是显式指定的。
# 一旦服务名改过，旧容器就成了另一个 service 的"孤儿"，但仍占着同一个
# container_name —— compose 会先创建新容器再清孤儿，于是撞名失败。
# 这里先按标签判断，把不属于当前 (project, service) 的同名容器删掉。
SERVICE_NAME="$(compose config --services 2>/dev/null | head -1)"
PROJECT_NAME="$(basename "${APP_DIR}")"
CONTAINER_NAME="$(compose config 2>/dev/null | grep -E '^\s*container_name:' | head -1 \
                   | sed -E 's/.*container_name:[[:space:]]*"?([^"[:space:]]+)"?.*/\1/')"

if [[ -n "${CONTAINER_NAME}" ]]; then
  for cid in $(docker ps -aq --filter "name=^/${CONTAINER_NAME}$"); do
    svc=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "${cid}")
    prj=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "${cid}")
    if [[ "${svc}" != "${SERVICE_NAME}" || "${prj}" != "${PROJECT_NAME}" ]]; then
      log "移除冲突旧容器 ${cid}（service=${svc} project=${prj}）"
      docker rm -f "${cid}" >/dev/null
    fi
  done
fi

compose up -d --remove-orphans
compose ps

# ── 5. 健康检查（只确认上线，不做功能测试）──────────────────────────────────
log "等待健康状态……"
for _ in $(seq 1 30); do
  state=$(docker inspect code-compiler --format '{{.State.Health.Status}}' 2>/dev/null || echo none)
  [[ "$state" == "healthy" ]] && { log "✓ 容器健康"; break; }
  sleep 2
done

log "版本确认："
curl -fsS http://localhost:3000/health && echo
log "新前端资源："
curl -fsS -o /dev/null -w "  /js/workspace.js → HTTP %{http_code}\n" http://localhost:3000/js/workspace.js
log "工作区 API："
curl -fsS -w "\n" http://localhost:3000/api/workspace/tree
log "完成。回滚命令：./deploy.sh --rollback"
