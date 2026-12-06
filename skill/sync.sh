#!/usr/bin/env bash
# 把 relanim 技能包部署到 OpenCode 技能目录，并装一个 `relanim` 命令。
#
# 为什么可以软链（与 quota-guard 插件相反）：
#   实测 OpenCode 的**技能**发现**跟随符号链接**（插件不跟随，见 HANDOFF §4 坑 ⑧）：
#     ① rm 掉 ~/.config/opencode/skills/relanim → 新会话的技能列表里 relanim 消失
#     ② 重新 ln -s → 新会话的技能列表里 relanim 回来
#   所以仓库**同时是唯一真源**，不需要复制，也就没有"部署目录漂移"这个问题。
#   若某个宿主的技能发现不跟随软链，用 `./sync.sh copy` 退回复制模式（那时才有漂移）。
#
# 用法：
#   ./sync.sh             # 部署（软链技能目录 + 装 ~/.local/bin/relanim 命令）
#   ./sync.sh status      # 看当前部署状态
#   ./sync.sh remove      # 卸载（只删链接与命令，不动仓库）
#   ./sync.sh copy        # 退回复制模式（目标已存在则先备份）
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILLS="${OPENCODE_SKILLS:-$HOME/.config/opencode/skills}"
BIN="${OPENCODE_BIN:-$HOME/.local/bin}"
NAME="relanim"
DST="$SKILLS/$NAME"
SHIM="$BIN/$NAME"

status() {
  printf '技能目录   %s\n' "$SKILLS"
  if [ -L "$DST" ]; then printf '  %s -> 软链 %s\n' "$DST" "$(readlink "$DST")"
  elif [ -d "$DST" ]; then printf '  %s -> 真实目录（复制模式）\n' "$DST"
  else printf '  %s -> 不存在\n' "$DST"; fi
  printf '命令       %s\n' "$SHIM"
  if [ -e "$SHIM" ]; then printf '  %s\n' "$(head -1 "$SHIM")"; else printf '  不存在\n'; fi
  if ! echo ":$PATH:" | grep -q ":$BIN:"; then printf '⚠  %s 不在 PATH 里：命令要用绝对路径调用\n' "$BIN"; fi
}

deploy() {
  mkdir -p "$SKILLS" "$BIN"
  if [ -e "$DST" ] && [ ! -L "$DST" ]; then
    echo "⚠  $DST 已存在且不是软链（可能是旧的复制部署）"; echo "   → 先 ./sync.sh remove，或改用 ./sync.sh copy"
    exit 1
  fi
  ln -sfn "$SRC" "$DST"
  cat > "$SHIM" <<EOF
#!/usr/bin/env bash
# relanim 命令：转发到技能包的统一 CLI（软链到仓库，改仓库即生效）
exec node "$DST/scripts/relanim.mjs" "\$@"
EOF
  chmod +x "$SHIM"
  echo "✅ 已部署：$DST -> $SRC（软链，跟随仓库）"
  echo "✅ 已安装命令：$SHIM"
  echo "   自检：relanim doctor"
}

copy_mode() {
  mkdir -p "$SKILLS"
  if [ -L "$DST" ]; then rm -f "$DST"; fi
  if [ -d "$DST" ]; then mv "$DST" "$DST.bak.$(date +%s)"; echo "旧目录已备份"; fi
  cp -a "$SRC" "$DST"
  deploy
  echo "⚠  复制模式：仓库改了要重新 ./sync.sh copy（无自动同步）"
}

remove() {
  [ -L "$DST" ] && rm -f "$DST" && echo "已删软链 $DST"
  [ -d "$DST" ] && ! [ -L "$DST" ] && rm -rf "$DST" && echo "已删目录 $DST"
  [ -e "$SHIM" ] && rm -f "$SHIM" && echo "已删命令 $SHIM"
  echo "✅ 已卸载（仓库未改动）"
}

case "${1:-deploy}" in
  deploy) deploy ;;
  status) status ;;
  remove|uninstall) remove ;;
  copy) copy_mode ;;
  *) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
