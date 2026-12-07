# 在 Windows 11 上运行 relanim

> 本仓库在 Linux 上开发（Ubuntu 26.04 / Intel Arc Pro B60）。
> 本文列出**在 Windows 上能跑什么、怎么跑、哪些是 Linux 专有**。
>
> **2026-12-06 实测环境**：Windows 11 10.0.26300 · Core 7 251TE / 31.7 GB ·
> Intel Arc Pro B60（OpenVINO `GPU.1`）· Node 26.14.0 · Python 3.14 ·
> MSYS2 ffmpeg 9.1（`--enable-librsvg`）· OpenVINO 2026.5.0。
>
> **当前状态**：`npm run check` **19/19 全绿**（Windows 实测）；
> 本地 Qwen3-VL-8B 已从 ModelScope 下载并校验（30 文件 / 5.09 GB），
> **VLM 验收实测：bench-01 9/9 · 夹具 8/8**（见 §4）。

## 1. 准备

| 项 | 要求 |
|:---|:---|
| Node | **≥ 22**（`package.json` 的 `engines`）；本机实测 26.14.0 LTS |
| npm | 随 Node。**PowerShell 默认禁止 `npm.ps1`** → 用 `npm.cmd`，或 `Set-ExecutionPolicy -Scope Process Bypass` |
| ffmpeg / ffprobe | 仅在**导出 GIF/MP4** 与 **VLM 抽帧**时需要，且必须带 `--enable-librsvg` |
| Python | 仅本地 VLM 需要；本机 3.14 |
| 依赖安装 | **`npm ci`**（仓库不带 `node_modules`，里面是 Linux 二进制） |

```powershell
winget install --id OpenJS.NodeJS.LTS -e
winget install --id MSYS2.MSYS2 -e
C:\msys64\usr\bin\bash.exe -lc "pacman -S --needed mingw-w64-ucrt-x86_64-ffmpeg"
# 把 C:\msys64\ucrt64\bin 加进用户 PATH（新终端生效）
$env:PATH = "C:\msys64\ucrt64\bin;$env:PATH"
ffmpeg -buildconf | findstr librsvg     # 必须看到 --enable-librsvg

cd <repo>
npm.cmd ci
```

> **为什么是 MSYS2**：Gyan / BtbN 的 Windows ffmpeg 构建**不含 librsvg**，
> 而本项目的导出与 VLM 抽帧都靠 `ffmpeg` 直吃 SVG（ADR-0019）。
> MSYS2 是原生 Windows 工具链，不是 WSL。

## 2. 先跑什么

```powershell
npm.cmd run check                       # 19 道，约 1 分钟（含 ffmpeg 导出）
node scripts/export-verify.mjs          # → EXPORT OK 48/48
node scripts/vlm/check.mjs --help       # 本地/云端 VLM 验收的用法
```

`npm run check` 的 19 道：DSL / 布局 ×6 / 时间轴 / E2E / 反馈 ×3 / 差异 /
skill / export / regression / render-types / schema-defaults / schema-consumed / svg2scene。
**只有 `export-verify` 依赖 ffmpeg**；没有 ffmpeg 时其余 18 道仍应全绿。

## 3. 已知的 Windows 差异

| 位置 | 问题 | 现状 |
|:---|:---|:---|
| `scripts/skill-verify.mjs` | 原先调 `sha1sum`（Windows 没有） | **已修**：改用 `node:crypto` |
| `packages/export/src/ffmpeg.mjs` | 自写 `which()` 不追加 `.exe` | **已修**：win32 试 `ffmpeg` 与 `ffmpeg.exe` |
| `scripts/vlm/render.mjs` | 用 `${ROOT}/` 拼路径（Windows 是 `\`） | **已修**：改用 `path.relative()` |
| `scripts/skill-e2e.mjs` | 沙箱硬编码 `/tmp/opencode` | **已修**：改用 `os.tmpdir()` |
| `skill/scripts/relanim.mjs` | `doctor` 只查 `/usr/bin/ffmpeg` | **已修**：win32 按 PATH 找 `ffmpeg.exe` |
| `scripts/render-verify.mjs`<br>`skill/scripts/relanim.mjs` | 固定路径找 Playwright | 可选验证；没装会自动跳过，不影响产物 |
| `docs/`、`私有环境说明` | `/data/**`、`webgen`、`vl`、TTS 是 Linux 专有 | 不在 `npm run check` 内 |
| 模型文件 | 在 Linux ext4 分区，Windows 原生读不了 | 见 §4 的复制步骤 |

**纯 JS 部分（布局/时间轴/渲染/反馈/回归/断言闸门）不含 POSIX 依赖**；
以上修复已提交（`e3ec11a` 起）。

## 4. 本地 Qwen3-VL-8B（Windows）

> 以下 `C:\ai` / `C:\models` 是本机示例路径；换机器按需替换。

### 4.1 运行时

| 项 | 值 |
|:---|:---|
| 模型 | `OpenVINO/Qwen3-VL-8B-Instruct-int4-ov` |
| 位置 | `C:\models\qwen3-vl-8b-int4\`（统一目录 `C:\models` 下按模型分子文件夹） |
| Python venv | `C:\ai\venv-openvino\` |
| 版本 | `openvino==2026.5.0` · `openvino-genai==2026.5.0` · `openvino-tokenizers==2026.5.0.0` |
| 设备 | **`GPU.1` = Arc Pro B60**（`GPU.0` 是 UHD 770 iGPU） |
| 薄壳 | `C:\ai\vl-server\server.py`（仓库外）· OpenAI 兼容：`/health` `/v1/models` `/v1/chat/completions` |
| 端口 | `127.0.0.1:<port>` |

```powershell
# 查看设备（应看到 GPU.1 = Arc Pro B60）
C:\ai\venv-openvino\Scripts\python.exe -c "import openvino as ov; c=ov.Core(); [print(d, c.get_property(d,'FULL_DEVICE_NAME')) for d in c.available_devices]"

# 启动 / 停止
C:\ai\vl-server\start-vl.cmd
C:\ai\vl-server\stop-vl.cmd
# 健康检查
curl.exe http://127.0.0.1:<port>/health
```

### 4.2 模型文件获取

**首选：ModelScope 直链下载**（实测约 24 MB/s，支持 Range 续传）：

```powershell
powershell -ExecutionPolicy Bypass -File C:\models\download-model-from-modelscope.ps1
# 30 个文件逐个 sha256 校验 → MODEL OK（5.09 GB）
```

**备选：从 Linux 分区复制**（不联网）。Windows 原生读不了 ext4；本机没装 ext4 驱动，
需要重启进 Linux 把 `/data/models/qwen3-vl-8b-int4` 复制到 `C:\models\qwen3-vl-8b-int4`。
详细命令见 `C:\models\README-model-copy.md` 与 `copy-model-from-linux.sh`。

回 Windows 后统一校验：

```powershell
powershell -ExecutionPolicy Bypass -File C:\models\verify-model.ps1
# → MODEL OK（3/3 大文件 sha256 一致）
```

### 4.3 让 relanim 用上本地 VLM

```powershell
# 方式 A（推荐）：技能入口。端点没起时按 vlm.config.json 的 localStart 拉起；
# 服务端闲置 120s 自动退出释放显存（ADR-0027）
relanim vlm demos/bench-01 --frames 1
# → VLM OK 1/1 scenes · 9/9 claims

# 方式 B：直接 npm（要求端点已经起来）
$env:VLM_BASE_URL = "http://127.0.0.1:<port>/v1"
$env:VLM_MODEL    = "qwen3-vl-8b"
npm.cmd run vlm:check -- demos/bench-01 --frames 1
```

> 本机 `vlm.config.json`（gitignored）已配
> `baseURL/model/localStart/localStop/idleSeconds=120`。
> `localStart` 是**显式**的（ADR-0027）：没有它技能只验证已启动的端点，不会猜端口。
> `/health` 不计入活动，所以探活不会阻止闲置退出。

> 薄壳在仓库外，是为了先验收、再决定是否入库（入库要走任务 + ADR）。
> 它只接受 `data:image/...;base64,...`，与 `scripts/vlm/client.mjs` 的请求一致。

## 5. Skill 部署（Windows / OpenCode）

技能目录用 **Junction** 指向仓库（不是复制，改仓库即生效）：

```powershell
cmd /c mklink /J "$env:USERPROFILE\.config\opencode\skills\relanim" "<repo>\skill"
```

`relanim.cmd` 放在 `C:\ai\bin` 并加入用户 PATH：

```bat
@echo off
node "<repo>\skill\scripts\relanim.mjs" %*
```

验收：

```powershell
relanim doctor       # node / 引擎根 / kiwi.js / ffmpeg 都应 ok
relanim templates
relanim new $env:TEMP\s1 --template stack --theme neon-night
relanim verify $env:TEMP\s1     # → ok 4e
relanim compile $env:TEMP\s1 -o $env:TEMP\s1\out.html
```

> OpenCode 实测能发现这个 Junction（技能列表出现 `relanim`）。
> 若系统不允许 Junction，可退化为复制 `skill/`，但后续仓库改动不会自动同步。

## 6. 换行符

仓库已加 `.gitattributes`：**`* text=auto eol=lf`**。
请让 git 保持 LF：

```powershell
git config core.autocrlf false
git config core.filemode false   # 仓库已设；NTFS 没有可执行位
git status                        # 应该是干净的
```

> 仓库里只有 2 个文件带可执行位（`skill/scripts/relanim.mjs`、`skill/sync.sh`）。
> NTFS 不保存 Unix 可执行位；`core.filemode=false` 后不会误报 modified。

## 7. 云端 VLM（可选，替代本地）

Token Plan 的 Base URL 与坑见 `私有研究记录/2026-12-06-token-plan-vlm-access.md`。
**必须用 `https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`**；
用 `dashscope.aliyuncs.com` 打 `sk-sp-` key 会一直 401。

```powershell
copy vlm.config.example.json vlm.config.json
$env:VLM_API_KEY = "<key>"     # 只放环境变量
npm.cmd run vlm:check -- demos/bench-01 --frames 1 --no-start
```
