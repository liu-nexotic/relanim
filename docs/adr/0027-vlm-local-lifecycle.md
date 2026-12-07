# ADR-0027: VLM 本地生命周期 —— 显式 `localStart` + 服务端闲置退出

- 状态：accepted
- 日期：2026-12-06
- 会话：`ui-02`
- 模型：`deepseek/deepseek-flash`
- 相关：ADR-0026（VLM 后端可插拔）

## 背景

ADR-0026 把 `vlm:check` 与具体模型/端口解耦，但**没有规定本地端点由谁起停**。
在 Windows 上手动 `start-vl.cmd` 后很容易忘记关，Qwen3-VL-8B 会长期占用约 5 GB 显存。
另一方面，如果技能悄悄探测 `127.0.0.1:<port>` 并自动拉起，就违反了 ADR-0026 的
「没有隐式默认端点」——换一台机器会变成神秘的 ECONNREFUSED。

## 候选方案

| 方案 | 优点 | 缺点 |
|:---|:---|:---|
| A 技能隐式探测固定端口并自动 start | 最省事 | 违反 ADR-0026；换机器/换端口就神秘失败 |
| B 技能按**显式配置** `localStart` 拉起；服务端自己负责闲置退出 | 不猜端点；多客户端安全 | 每个平台要提供 start 命令 |
| C wrapper 在调用结束后起一个定时器 stop | 实现简单 | 其他客户端正在用时会被误杀；不覆盖手工调用 |

## 决定

选 **B**：

1. `relanim vlm <scene>` 只在端点**未启动**且 `vlm.config.json`（或 `VLM_LOCAL_START`）
   显式给出 `localStart` 时才拉起；没有配置就退出码 2，并给出可复制示例。
   **`localStart` 必须幂等**：已健康 → 立即返回；正在加载 → 等健康；未启动 → 拉起。
   wrapper 每次都调用它，不自己先探活，避免“加载中”被误判成“未启动”而重复起进程。
2. 服务端记录最近一次 `/v1/models` 或 `/v1/chat/completions` 的时间；
   闲置 `VLM_IDLE_SECONDS`（默认 **120s**）后自行退出，释放显存。
3. `/health` **不计入活动**，避免探活把进程一直吊着。
4. wrapper 不立即 stop：生命周期属于服务端，不属于某一次 CLI 调用。

## 理由

- 保留 ADR-0026 的「无隐式默认端点」：`localStart` 是显式配置，不是猜测。
- 生命周期放在服务端：多个客户端（技能、`npm run vlm:check`、手工 curl）共享同一个
  「最近活动」时间，不会出现「A 刚用完、B 还在用，wrapper 把服务停了」。
- Windows 上 `localStart` 可以是 `C:\ai\vl-server\start-vl.cmd`；
  Linux 上可以是 `vl start`，两端共享同一套技能命令。

## 后果

- 正面：`relanim vlm` 一条命令即可按需使用；闲置自动释放显存；换端点只改配置。
- 负面 / 需要接受的代价：每个平台必须提供一个 `localStart`（以及可选的 `localStop`）；
  服务端必须实现 idle watchdog（Windows 薄壳已实现）。
- 后续：Linux 的 `vl` 如果要同样的「闲置释放」，需要在 `env-*` 侧加同样的 watchdog；
  这不是本项目仓库的职责。

## 回滚

删掉 `localStart` / `VLM_LOCAL_START` 即回到「只验证已启动或远端端点」；
`relanim vlm --no-start` 也保留这一行为。技能 CLI 的 `vlm` 子命令本身仍可用。
