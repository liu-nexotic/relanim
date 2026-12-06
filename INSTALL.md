# Install relanim

> 目标：把仓库 clone 下来后，一条命令把 `relanim` 技能装进 OpenCode，并得到一个 `relanim` 命令。

## 前提

| 项 | 要求 |
|:---|:---|
| Node | **≥ 22** |
| OpenCode | 桌面或 CLI |
| Git | 可 clone 本仓库 |
| ffmpeg | 可选；导出 GIF/MP4、VLM 抽帧时需要，且要带 `librsvg` |
| 视觉端点 | 可选；`relanim vlm` 需要一个 OpenAI 兼容端点（本地/云端） |

## 一键安装（Linux / macOS / Windows）

```bash
git clone https://github.com/liu-nexotic/relanim.git
cd relanim
npm ci
node scripts/install-skill.mjs
relanim doctor
```

Windows PowerShell 用 `npm.cmd ci`（执行策略可能禁止 `npm.ps1`）：

```powershell
git clone https://github.com/liu-nexotic/relanim.git
cd relanim
npm.cmd ci
node scripts/install-skill.mjs
relanim doctor
```

安装脚本做四件事：

1. 把 `skill/` 链到/复制到 `~/.config/opencode/skills/relanim`
   （Linux 用软链，Windows 优先 junction，失败则复制）
2. 写 `~/.local/bin/relanim`（Windows 是 `relanim.cmd`），
   并把 `RELANIM_ROOT` 指向当前 clone
3. Windows 把 `~/.local/bin` 加入用户 PATH
4. 如果 `node_modules/kiwi.js` 不在，自动跑 `npm ci`

已有技能目录默认备份为 `relanim.bak-<timestamp>`；要覆盖用：

```bash
node scripts/install-skill.mjs --force
```

自定义前缀（测试/多用户）：

```bash
node scripts/install-skill.mjs --prefix /tmp/relanim-home
```

## 验收

```bash
relanim doctor
# node / 引擎根 / kiwi.js / [ffmpeg] 全部 ok

relanim templates
relanim new /tmp/demo --template stack --theme neon-night
relanim verify /tmp/demo        # → ok 4e
relanim compile /tmp/demo -o /tmp/demo/out.html
```

Windows 下把 `/tmp/demo` 换成 `%TEMP%\demo`。

**新开一个 OpenCode 会话**，技能列表里应出现 `relanim`。

## 可选：VLM 渲染验收

```bash
cp vlm.config.example.json vlm.config.json
# 填 baseURL / model；key 只放环境变量
relanim vlm demos/bench-01 --frames 1
```

- 没有 `localStart` 时只验证已启动的端点，不猜端口（ADR-0027）。
- 本地端点可以由 `vlm.config.json` 的 `localStart` 按需拉起；
  服务端闲置 `idleSeconds`（默认 120s）自动退出。
- 模型权重不随仓库分发。

## 卸载

Linux/macOS：

```bash
rm -rf ~/.config/opencode/skills/relanim ~/.local/bin/relanim
# 仓库本身可以保留或删除
```

Windows：

```powershell
Remove-Item "$HOME\.config\opencode\skills\relanim" -Recurse -Force
Remove-Item "$HOME\.local\bin\relanim.cmd" -Force
# 如不再需要，从用户 PATH 移除 %USERPROFILE%\.local\bin
```

## 说明

- 本仓库是**公开分发**：引擎 + skill + 设计文档。
  内部会话日志、交接/看板/进度记录不随公开仓库分发。
- `AGENTS.md` 是开发硬规则；`skill/SKILL.md` 是 Agent 使用入口。
- 许可证：MIT。
