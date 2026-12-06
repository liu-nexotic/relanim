# ADR-0026: VLM 后端可插拔 —— 框架不绑定模型与部署方式

- 状态：**accepted**
- 日期：2026-12-06
- 会话：`ranim-17`（父 `ui-02`）
- 模型：`deepseek/deepseek-flash`
- 相关：ADR-0023（VLM 渲染验收：感知 / 判定分离）、ADR-0018（`check` 与服务解耦）、
  ADR-0019（导出 = ffmpeg 直吃 SVG）
- 实测：`私有研究记录/2026-12-06-token-plan-vlm-access.md`（云端端点与吃图能力）

## 背景

ADR-0023 把"看渲染帧"建成了一条独立验收通道，但实现把**部署细节焊死进了框架**：

| 位置 | 焊死的东西 |
|:---|:---|
| `client.mjs` | `BASE = VL_BASE ?? "http://127.0.0.1:8082"`、`MODEL = VL_MODEL ?? "qwen3-vl-8b"` |
| `client.mjs` | 无 `Authorization` 头 → 云端 API 打不了 |
| `check.mjs` | 无条件 `vl start/stop`（Linux 专有命令） |
| `skill/**` | 直接写"需要本地 vl :8082"、"本地 Qwen3-VL" |

而人马上要在 **Windows 11** 上验证平台可用性，本地 `vl`（OpenVINO + Intel Arc）**只在 Linux**。
skill 的目标用户只需要"一个会看图、会报框的模型"，不该知道宿主用的是本地 8B 还是云端 flash。

## 候选方案

| 方案 | 优点 | 缺点 |
|:---|:---|:---|
| A 保留本地默认，另加一套 `--api` 分支 | 旧命令不变 | 两套代码路径；换平台仍然先撞上 8082 的 ECONNREFUSED；skill 仍写死本地 |
| B 单一 `resolveBackend()`，**无隐式默认**，本地/云端只是配置（选中） | 代码一条路径；换平台只改配置；错误能说清"缺什么" | 不配置就跑不了 `vlm:check` |
| C 自动探测：先试 8082，失败再读环境变量 | 看似省事 | 静默的 1.5s 探活 + 不可预测的失败原因；远端端点会被误判成"本地可管理" |

## 决定

1. 新增 `scripts/vlm/backend.mjs`：`resolveBackend({flags})` 返回
   `{baseURL, chatURL, apiKey, model, managed, source}`。
2. 配置优先级（后者覆盖前者）：**内置默认（无） ← `vlm.config.json` ← 环境变量 ← CLI 参数**。
   - 环境变量：`VLM_BASE_URL` · `VLM_API_KEY` · `VLM_MODEL` · `VLM_MANAGE` · `VLM_API_KEY_ENV`
   - CLI：`--base-url` · `--model` · `--api-key-env`
3. **没有 baseURL 或 model 就报错**（退出码 2），并在消息里给本地/云端两条可复制示例。
4. `baseURL` 规整：可写"到 `/v1`"，也可写完整 `/chat/completions`；统一成 `…/v1` 根，
   补全接口固定为 `${root}/chat/completions`。
5. **`managed` 判定规则**：`managed = isLoopback(baseURL) && VLM_MANAGE∈{1,true,yes,on}`。
   - `isLoopback` = host 属于 `127.0.0.1` / `localhost` / `::1` / `[::1]` / `0.0.0.0`。
   - 远端 API **永远不 start/stop**（即使误设 `VLM_MANAGE=1`，也只是 `managed=no`）。
   - `managed=no` 时 `check.mjs` 打印"端点由外部管理"，不报错；`--no-start` 对远端是空操作。
6. 鉴权：有 key → `Authorization: Bearer <key>`；无 key → 不加头（本地端点）。
   - key 来源：`VLM_API_KEY` > `--api-key-env` 指向的变量 > 文件 `apiKey`（仅本地调试）。
   - **key 不进任何文件、日志、提交**；输出只显示"已配置（长度 N）"。
7. 不烧 token 的预检：`GET ${root}/models`。401/403 → 直接退出码 2；404 → 继续（部分兼容服务无此接口）；
   连不上 → 退出码 2。`managed=yes` 且探活成功时跳过。
8. 退出码语义不变（ADR-0023）：`0` 通过 · `1` 断言失败 · `2` 服务/鉴权/解析不可用。

## 理由

- **框架只该依赖接口，不该依赖部署**。OpenAI 兼容的 `/chat/completions` 是这两类端点的公共面；
  端口、模型名、key、起停方式都是**环境属性**，属于配置。
- **静默默认 = 换环境就神秘失败**。`127.0.0.1:8082` 在开发机上"总是能跑"，交付到 Windows 上
  就变成 ECONNREFUSED + 一句"VLM 不可用"，用户无从知道该配什么。显式报错把"缺配置"变成
  一条带两条示例的可操作信息。
- **managed 必须与"端点在哪"绑定**。让工具去 `vl stop` 一个云端端点不仅无意义，还会掩盖
  "你以为在管本地服务"的误解；反过来，远端被误 stop 也会打断别人的服务。
- **skill 与模型解耦**是同一原则的对外投影：skill 的读者需要的是"有个视觉端点"，不是"我们家的部署"。

## 后果

- **正面**
  - 换平台/换模型只改 `vlm.config.json` 或环境变量；`scripts/vlm/**` 零改动。
  - 云端与本地共用一条代码路径，负向对照在两个后端上都能复现。
  - skill 目录可独立分发：不含端口、模型名、起停命令。
- **负面 / 需要接受的代价**
  - **不配置就跑不了 `vlm:check`**（首次使用多一步）。但该命令**不在** `npm run check` 内，
    主链（18 道闸门）不受影响（ADR-0018）。
  - `vlm.config.json` 成为本地私有文件，必须进 `.gitignore`；团队共享配置只能共享模板。
  - `managed=yes` 仍假定本机有 `vl` 命令；非 `vl` 的本地服务请用 `managed=no` 自行起停。
- **后续需要做的事**
  - 若要支持"自定义启动命令"，再加 `VLM_START_CMD`（需要时新开 ADR，不在本条预设）。
  - 云端成本随帧数线性放大：默认每场景 1 帧，`--frames` 自己控制。

## 回滚

删 `scripts/vlm/backend.mjs`，把 `client.mjs` 的 `BASE/MODEL` 常量恢复为旧值、
`check.mjs` 改回无条件 `start/stop` 即可；`packages/**`、`demos/**`、`scripts/snapshots/**` 全程零改动。
`vlm.config.json` 是本地文件，删掉无副作用。
