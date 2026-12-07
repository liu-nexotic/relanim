# ADR-0018: 本地模型适配层 —— 片段化提示、后处理与无感回退

- 状态：**accepted**
- 日期：2026-10-17
- 会话：`ranim-07`
- 模型：`deepseek/deepseek-v4-flash`
- 取代：无（落在 ADR-0002 / ADR-0003 划定的"本地模型是加速项"框架内）
- 依据：`../research/2026-10-16-local-model-verification.md` · `私有环境说明` §4「本地推理栈」

## 背景

阶段 6 要把 `WEBGEN-4B`（4.02B，Q4_K_M，`llama-server` @ `127.0.0.1:<port>`）接进引擎。
ADR-0002 定的策略是"引擎侧承担适配层，不让模型学 DSL"；ADR-0003 定的原则是
"模型**不在确定性核心链路**上"。轮到实现，必须回答三个具体问题：

1. **让模型产出什么？** 它只会"提示 → HTML"，不理解帧与时间轴（`docs/design.md` §7）。
2. **截断怎么办？** 实测 WEBGEN-4B 写整页会在 `max_tokens=4096` 时仍
   `finish_reason=length`、`</html>` 不闭合，且不断追加 section
   （`ui-01` 与 `ranim-07` 各自复现）。
3. **它裹 markdown 围栏怎么办？** 实测输出形如
   `当然可以！…\n```html\n<!DOCTYPE html>…` —— 直接落盘就是不可用的 HTML。

## 候选方案（针对问题 2：截断）

| 方案 | 做法 | 优点 | 缺点 | 实测 |
|:---|:---|:---|:---|:---|
| A 放大预算 | `max_tokens` 提到 4000+ | 不用改提示 | **并不收敛**：模型继续加章节；单次 49.8 s；显存/时间都浪费 | ✗ 4096 tok 仍未收尾 |
| B 强制补闭合 | 让它写整页，适配层补 `</html>` | 产物"看着完整" | 页面臃肿、语义漂移、延迟 10×；补闭合只是掩盖没写完 | ✗ |
| **C 只出片段** | 提示要求**一个精简片段**（h1 + 一段 + 一个列表），页面外壳由**引擎**提供 | 119–320 tok、1.3–2.3 s、`finish_reason` 多为 `stop`、标签天然闭合；模型只贡献文案与样式 | 模型不再"设计整页"（本就不该它做） | ✅ 采用 |

## 决定

**采用方案 C，并把"模型输出"降级为引擎页面上的一个叠层。**

适配层流水线固定为：

```
scene/timeline → buildEngineHtml()（确定性，永远先算出来 = 回退产物）
              → probe(/v1/models, ≤1.5s) ─不可用→ 回退
              → toPrompt() → chat(硬超时) ─失败→ 回退
              → postprocess(剥围栏/整页转片段/去外链/补闭合/顶层截断/丢半截标签)
              → validate(片段) ─不合格→ 回退
              → mergeIntoEngine(叠层注入) → validatePage(整页) ─不合格→ 回退
```

四条硬规则：

1. **回退产物 = 引擎产物，逐字节相同。** 不是"近似一致"，是 `r.html === engineHtml`。
   回退不是错误：CLI 退出码仍为 0，`via=engine` + `reason` 说明原因。
2. **模型片段只当叠层。** 注入在 `#stage` 之前、左下角；模型的 `<script>` 一律剥掉，
   模型的 `<style>` 插在引擎 `<style>` **之前** —— 同特异性时引擎规则胜出，
   所以**模型改不动动画核心的布局**。
3. **校验双闸门。** 片段判据（无围栏 / 闭合 / 无外链 / 非空）与整页判据
   （自包含 / `<!DOCTYPE` / `</html>` 闭合 / 带 `window.relanim`）与
   `scripts/e2e-verify.mjs` **同源**。两道任一不过就回退。
4. **闸门不进 `npm run check`。** `check` 必须与网络/服务解耦、保持确定性；
   T-026 的闸门是独立的 `npm run local:verify`（离线可跑，含回退与 mock 端点）。

## 理由

1. **截断是模型的稳定特征，不是偶发 bug。** 用"限制输出规模"去适配一个
   "永远写不完"的生成器，比"事后补闭合"和"赌更大预算"都便宜且可控。
2. **"只出片段"让引擎的强项回到它该在的位置。** 页面外壳、动画、播放入口
   本来就有确定性实现；模型加它真正擅长的东西（措辞、配色、语义结构）。
3. **逐字节回退是"不在核心链路"的**可机械验证**形式。** 只要回退产物与纯引擎相同，
   接入与否就不会改变任何已有判据（这也是 `local:verify` 里"与 compile CLI 逐字节一致"那条断言的意义）。
4. **叠层方案让"模型最坏情况"有界**：最坏是这一块不好看，动画本体不受影响。
5. **`<script>` 全剥 + 外链全剥** 保住 ADR-0008 的单文件自包含约束，也让"模型输出"不必被信任。

## 后果

- **正面**
  - 端到端 1.3–2.3 s / 195–320 completion tok（提示 330–399 tok，`cached_tokens` 命中后近乎免费）
  - 回退判定近乎零成本：死端口 `ECONNREFUSED` → probe **0 ms**；会挂起的地址 → 精确停在**门限 1.5 s**
  - 产物仍是单文件、离线可播、`window.relanim` 可用（浏览器实测通过）
  - 零新增依赖；上游 `packages/{layout,timeline,render}/**` 零改动
- **负面 / 要接受的代价**
  - 模型不负责整页设计，视觉贡献限于一块叠层（有意为之）
  - `finish_reason=length` 仍会出现（bench-03 实测）：靠 `dangling-tag-dropped` +
    `unclosed-closed` 修成合法片段；修不好就回退
  - **模型侧不承诺可复现**（ADR-0003）：`temperature:0 + seed:0` 本会话可复现，但不作为契约；
    被保证可复现的只有回退路径
  - 并发无收益：`llama-server --parallel 1` 会把并发请求**串行排队**
    （3 并发 wall 4531 ms），故适配层**不做并发池**
- **后续需要做的事**
  - 端点仍未开机自启（`env-*` 职责）；CI/无人值守场景必须依赖回退路径
  - 若将来换模型（`AnimTOON` 导出后端、或更大的 coder 模型），
    只需替换 `src/prompt.mjs` 与 `src/postprocess.mjs`，编排与回退不动

## 回滚

- 不传 `--via local` 即回到纯引擎路径（`npm run synth -- --via engine` / `relanim compile`），
  **零影响**：适配层是旁路，`packages/local/**` 没有任何上游被它 import。
- 彻底移除：删 `packages/local/` 与 `packages/cli/bin/synth.mjs`，
  移出 `package.json` 的 `synth` / `local:verify` / `local:report` 三条 script。
- 上游（layout/timeline/render/feedback）从未被改动，无需回滚。
