#!/bin/sh
# ⛔ 拦截「全量测试套件」—— 只允许跑与本次改动相关的**定向子集**。
#
# 策略见 CLAUDE.md「⚠️ 测试执行策略（硬规矩，跨环境通用）」：
#   全量套件动辄 8 分钟，还会撞上一堆**与本次改动无关的既有失败**
#   （SSH / ACME / DNS01 / MQTT 那些要外部依赖的用例）⇒ 失败噪声掩盖真问题。
#
# 作为 Claude Code 的 **PreToolUse** 钩子挂在 Bash 上：
#   · 退出码 0 = 放行；**退出码 2 = 拦截**（stderr 回灌给模型，它会自行改窄）。
#
# 确实要跑全量时，显式加标记（会留在对话记录里，便于事后审计）：
#     ALLOW_FULL_TESTS=1 pytest tests/ -q        # 环境变量前缀
#     pytest tests/ -q   # allow-full-tests      # 命令内标记
#
# 放行判定（刻意保守：宁可误挡一次，也不要放过一次全量）：
#   · pytest 点名了具体测试文件（*.py）      ⇒ 定向子集，放行
#   · pytest 带 -k / -m 过滤                 ⇒ 定向子集，放行
#   · pnpm 脚本名在「全量清单」里且后面不是冒号 ⇒ 拦（比如 test:e2e 拦、test:e2e:report 不拦）
#   · npm test / npm run test / npm run test:coverage ⇒ 拦（完整命令词；test:unit 这类子集不拦）
#   · 裸 jest / npx jest（没点名测试文件、没带 --testPathPattern / -t）⇒ 拦
#
# ⚠️ **本文件是 compile-lab 自己的项目级副本** ⇒ 只管**本项目**的栈：Node/Jest。
#    工作区层那份（~/workspace/.claude/hooks/）是所有项目的并集（pytest / pnpm / npm+jest）。
#    ⚠️ **别的项目的钩子副本不需要跟着改** —— 各项目只覆盖自己用得到的栈，
#    各副本之间没有一致性校验，刻意允许按项目裁剪。

set -u

payload=$(cat)

# 从工具入参里取命令（python3 不可用时退回整段 payload 做粗判）
cmd=$(printf '%s' "$payload" | python3 -c '
import json, sys
try:
    data = json.load(sys.stdin)
except Exception:
    sys.exit(0)
print((data.get("tool_input") or {}).get("command") or "")
' 2>/dev/null) || cmd="$payload"

[ -z "${cmd:-}" ] && exit 0

# ── 放行标记 ────────────────────────────────────────────────────────────
case "$cmd" in
  *ALLOW_FULL_TESTS=1* | *allow-full-tests*) exit 0 ;;
esac

reason=""

# ── pytest ──────────────────────────────────────────────────────────────
case "$cmd" in
  *pytest*)
    # ⚠️ 先把「python -m pytest」这个**调用形式**里的 "-m" 摘掉 ——
    #    否则它会被误认成 pytest 的 "-m 标记过滤"参数而放行整个套件。
    norm=$(printf '%s' "$cmd" | sed 's/-m pytest/-m__INVOCATION__/g; s/-m pytest3/-m__INVOCATION__/g')
    # 点名了具体测试文件 ⇒ 定向子集
    #    （字符类里带上 <>：否则钩子自己提示的 "test_<相关模块>.py" 会被自己拦下）
    if printf '%s' "$norm" | grep -qE '[A-Za-z0-9_./<>-]+\.py'; then
      reason=""
    # 带 -k / -m 过滤 ⇒ 定向子集
    elif printf '%s' "$norm" | grep -qE '(^|[[:space:]])(-k|--tb|-m)([[:space:]]|=)'; then
      reason=""
    else
      reason="pytest 没有点名具体测试文件 ⇒ 这是在跑全量测试套件"
    fi
    ;;
esac

# ── pnpm 全量脚本 ───────────────────────────────────────────────────────
if [ -z "$reason" ]; then
  for s in \
    "test:e2e" "test:e2e:headless" \
    "test:suite" "test:suite:headless" \
    "test:smart" "test:smart:headless" \
    "test:ts:all" "test:ts:all:headless" \
    "test:ts:suite" "test:ts:suite:headless"
  do
    case "$cmd" in
      *"pnpm $s "* | *"pnpm $s" | *"pnpm run $s "* | *"pnpm run $s")
        reason="pnpm $s 会跑**全部**用例"
        break
        ;;
    esac
  done
fi

# ── npm / jest 全量脚本（compile-lab 这类 Node 项目）────────────────────
# ⚠️ 只认「完整命令词」：`npm test` / `npm run test` / `npm run test:coverage`
#    是全量；而 `npm run test:unit` / `npm run test:integration` 是定向子集
#    ⇒ 判定时要求 test 后面紧跟空格 / ; | & / 结尾（":" 不算 ⇒ 不误伤子集脚本）。
# ⚠️ 前缀只认「行首 / && / ; / |」—— 否则**文档里提到命令的文字**（比如
#    "⚠ `npm test` 是全量套件"）会被当成命令误拦。
if [ -z "$reason" ]; then
  if printf '%s' "$cmd" | grep -qE '(^|&&|;|\|)[[:space:]]*npm (run )?test([[:space:];|&]|$)'; then
    reason="npm test 会跑**全部**用例（unit + integration）"
  elif printf '%s' "$cmd" | grep -qE '(^|&&|;|\|)[[:space:]]*npm (run )?test:coverage([[:space:];|&]|$)'; then
    reason="npm run test:coverage 会跑**全部**用例"
  elif printf '%s' "$cmd" | grep -qE '(^|&&|;|\|)[[:space:]]*(npx )?jest([[:space:]]|$)'; then
    # 裸 jest / npx jest：没点名测试文件、也没带过滤 ⇒ 全量
    if ! printf '%s' "$cmd" | grep -qE '[A-Za-z0-9_./-]+\.(test|spec)\.(js|ts|mjs|cjs)|--testPathPattern|(-t|--testNamePattern)[[:space:]]'; then
      reason="jest 没有点名具体测试文件 ⇒ 这是在跑全量测试套件"
    fi
  fi
fi

if [ -n "$reason" ]; then
  cat >&2 <<'EOF'
⛔ 已拦截：本次命令会触发「全量测试套件」。

按 CLAUDE.md「⚠️ 测试执行策略」，只跑与本次改动相关的**定向子集**：
  · 后端：.venv/bin/python -m pytest tests/utest/test_<相关模块>.py -q   （点名具体测试文件）
  · 前端：node tests/smoke/smoke.cjs <页面名>                            （只冒烟改动涉及的页面）
  · 模型/迁移改动：再跑守结构的那几个同步测试（test_db_schema_*_sync.py）
  · Node 项目（compile-lab）：npm run test:unit / npm run test:integration
    或 npx jest tests/unit/<某个>.test.js                                  （只跑相关子集）

确实需要跑全量时，在命令里显式加标记（会留在对话记录里，便于事后审计）：
  ALLOW_FULL_TESTS=1 <命令>        或        <命令>   # allow-full-tests
EOF
  exit 2
fi

exit 0
