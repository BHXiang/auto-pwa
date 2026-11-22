#!/usr/bin/env bash
# 开发模式启动 GUI：挂仓库的编译产物 lib/（改完源码要先 `npm run build`）。
#
# 用法：
#   bash scripts/dev-web.sh
#   PWA_KB=off bash scripts/dev-web.sh          # 关掉经验库注入
#   PWA_KB=catalog bash scripts/dev-web.sh      # 只给目录
#
# 注意：启动前先确认没有旧的 `dsh web` 在跑（端口被占会启动失败，
# 日志在 ~/.dsh/logs/startup-*.log）。起来后开**新会话**，旧会话的工具表不会刷新。
set -euo pipefail
cd "$(dirname "$0")/.."
export PWA_KB="${PWA_KB:-pointer}"
export PWA_KB_WATCH="${PWA_KB_WATCH:-rules}"
exec pnpm dsh web --patch "$(pwd)/patch/auto-pwa.cordis.yml" "$@" --port 9527
