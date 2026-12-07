# `packages/local` —— 本地模型适配层（T-026 · 阶段 6）

> **定位（ADR-0002 / ADR-0003 / ADR-0018）**：本地模型（WEBGEN-4B）是**加速项**，
> **不在确定性核心链路上**。引擎自带的四层确定性渲染才是兜底 ——
> 模型不可用或产物不合格时**无感回退**，且与纯引擎路径**逐字节相同**。

## 1. 输入输出契约

```
scene.json ─┐
timeline.json ─┴─► buildEngineHtml()  ──► 引擎 HTML（确定性 · 永远先算出来 · 就是回退产物）
                        │
                        ├─ via=local ─► probe(/v1/models, ≤1500ms)
                        │                 │不可用 ────────────────► 回退：原样返回引擎 HTML
                        │                 ▼可用
                        │               toPrompt()  → 一个**精简片段**的提示（不含坐标，只含标题/条目/配色/布局意图）
                        │               chat(/v1/chat/completions, 硬超时)  → 模型原始输出
                        │                 │抛错/超时 ─────────────► 回退
                        │                 ▼
                        │               postprocess()  剥围栏 → 整页转片段 → 去外链 → 补闭合 → 顶层截断
                        │                 │校验不合格 ─────────────► 回退
                        │                 ▼
                        │               mergeIntoEngine()  片段作为「叠层」注入引擎页面
                        │                 │整页校验不合格 ─────────► 回退
                        │                 ▼
                        └───────────────────────────────────────► 最终 HTML（via=local）
```

**要点**：

| 环节 | 模块 | 做了什么 |
|:---|:---|:---|
| 健康闸门 | `src/probe.mjs` | `GET {base}/models`，**默认 1.5 s 门限**；不可达立刻回退，**不等生成超时** |
| 输入翻译 | `src/prompt.mjs` | 引擎产物 → 摘要（标题 / 条目 / 关系短语 / 主题配色 / 时间轴轨迹）；**只读入参，不做几何** |
| 推理客户端 | `src/client.mjs` | OpenAI 兼容，`AbortController` 硬超时，`temperature:0` + `seed:0` |
| 后处理 | `src/postprocess.mjs` | ①`stripFence` ②`extractFragment` ③`sanitize` ④`balance`（补闭合 + 顶层截断 + 丢半截标签） |
| 校验 | `src/validate.mjs` | 片段判据（无围栏/闭合/无外链/非空）与整页判据（自包含 + `window.relanim` + `</html>`） |
| 合成 | `src/merge.mjs` | 模型片段作为左下角**叠层**；模型内联样式放在引擎 `<style>` **之前**（同特异性时引擎胜出 → 模型动不了动画核心） |
| 编排 | `src/synth.mjs` | 上述流程 + **任何一步失败都原样返回引擎 HTML** |

**回退契约**（可机械验证）：`synth({via:"local"})` 在端点不可用 / 超时 / 校验失败时，
`r.html === synth({via:"engine"}).html`，**逐字节**；`r.via === "engine"`；`r.reason` 写明原因；退出码仍为 0。

## 2. 用法

```bash
npm run synth -- demos/bench-01 -o var/out.html --via engine          # 纯引擎（确定性）
npm run synth -- demos/bench-01 -o var/out.html --via local           # 本地模型（回退不报错）
npm run synth -- demos/bench-01 --via local --json                    # 机器可读摘要
npm run local:verify                                                  # 闸门（65+ 条断言，离线可跑）
npm run local:report                                                  # 对真实端点跑质量/延迟报告
```

端点由 `env-*` 侧管理：`webgen start|stop|status`（`<linux-tools>/serve-webgen.sh`）。
**本包从不启动端点** —— 没在跑就走回退。

## 3. 实测报告（2026-10-17，ranim-07）

环境：`llama-server` + `WEBGEN-4B-Preview-Q4_K_M`（4.02B），`http://127.0.0.1:<port>/v1`，
显存 3833/12282 MiB，端点探测 `17 ms`。

`npm run local:report -- --repeat 2`（每个场景连续两次）：

| 场景 | via | 推理延迟 | completion | finish | 原始输出 | 最终产物 | 后处理修补 | 两次一致 | 回退=引擎 |
|:---|:---|:---|:---|:---|:---|:---|:---|:---|:---|
| bench-01 | `local` | **1333 / 1391 ms** | 195 tok | `stop` | 466 B | 30.0 KB（+1418 B） | — | ✅ | ✅ 逐字节 |
| bench-02 | `local` | **1660 / 1698 ms** | 242 tok | `stop` | 526 B | 36.0 KB（+1478 B） | — | ✅ | ✅ 逐字节 |
| bench-03 | `local` | **2217 / 2243 ms** | 320 tok | **`length`** | 719 B | 39.2 KB（+1627 B） | `dangling-tag-dropped`, `unclosed-closed:ul+li` | ✅ | ✅ 逐字节 |

- **端到端 ≈ 1.3–2.3 s/场景**（提示 330–399 tok 预热后近乎免费：`cached_tokens` 命中）。
  产物比纯引擎大 1.4–1.6 KB —— 只多了一块叠层，动画本体不变。
- **`finish_reason=length` 会在真实场景出现**（bench-03 描述更长）。后处理把它修成
  闭合且自包含的片段 → `via=local` 仍然成立；修不好（例如在 `<head>` 里就被切断）才回退。
- **回退判定成本 ≈ 0**：死端口 `ECONNREFUSED` 时 probe **0 ms**；
  黑洞地址（会挂起）时精确停在门限 **1500 ms**（上限有界，不会拖住流水线）。
- **并发限制：`llama-server --parallel 1` → 请求被串行排队。**
  实测 3 个并发调用 wall **4531 ms**，与串行总耗时同级（各自自报延迟被排队时间拉长到
  1.6–4.5 s）。**适配层因此不做并发池** —— 并发不会提高吞吐，只会拉长尾延迟。
- **可复现性**：`temperature:0 + seed:0` 下本会话重复调用逐字节一致；
  但**不承诺**（ADR-0003：模型非确定性）—— 唯一被保证可复现的是**回退路径**。

### 真实模型输出长什么样（bench-03，逐字）

前 200 字（**无围栏**——这要归功于提示要求"只出片段"）：

```html
<h1 style="color:#e9edf7;">bench-03 · 冲突关系与密度超阈值</h1>
<p style="color:#94a3b8;">困难场景：① 两条 required 关系互相打架，预期最小冲突集 = [r-conflict-1, r-conflict-2]；② 8 个胶囊塞进容量 6 的区域，触发拥挤控制。零绝对坐标。</p>
<ul style="color:#e9edf7;">
  <li><span style="background:#4f8cff;color:#0f1220;padding:0.25rem 0.5rem;border-radius:4px;">1</span></li>
  …
```

末尾（`max_tokens=320` 被切断，**半个标签**）：

```
  <li><span style="background:#4f8cff;color:#0f1220;padding:0.25rem 0.5rem;border-radius:4px;"
```

→ 适配层 `dangling-tag-dropped` + `unclosed-closed:ul+li`，
最终片段收尾为 `…</li></ul>`。**不丢这个半截标签的话，浏览器会把后面的一切
（含引擎的 `<script>`）吞进属性值里。**

若反过来直接问"写一个完整落地页"（`ui-01` 复现过的形态），模型会给出：

```
当然可以！以下是一个使用 **HTML** 和 **Tailwind CSS** …的完整落地页…
```html
<!DOCTYPE html>
<html lang="zh" class="scroll-smooth">
<head>…
```

`finish_reason=length`、`</html>` 不闭合。适配层对此的做法是
**`fence-stripped` + `preamble-dropped` + `unwrapped-document`**；
若连 `<head>` 都没走完，判 `document-truncated-in-head` → **不合格 → 回退**。

### 浏览器侧自证

`var/local-shots/*.png`（Playwright，1280×720，`t=1.2`）：`window.relanim` 就绪、
SVG 已绘制、叠层在左下角、无控制台错误、页面无溢出。
产物落在 `var/`（`.gitignore`），用 `npm run local:report` + 上面的脚本可复现。

## 4. 关掉端点会怎样

```bash
webgen stop                                        # 或直接指向死端口
npm run synth -- demos/bench-01 -o var/x.html --via local
# html var/x.html 31.1KB · via=engine · fallback=endpoint unreachable:ECONNREFUSED
echo $?                                            # 0 —— 回退不是错误
cmp var/x.html var/e.html                          # 与 --via engine 逐字节相同
```

三个 bench 全部满足：**退出码 0、无报错、与纯引擎路径逐字节相同**。

## 5. 不做的事（边界）

- **不做并发池 / 不做重试风暴**：端点 `--parallel 1`，并发只会排队。
- **不把模型输出当代码执行**：`<script>` 一律剥掉，含 `<style>` 也放在引擎样式之前。
- **不承诺模型侧确定性**：只有回退路径逐字节可复现（这是"不在核心链路"的含义）。
- **不改上游**：`packages/{layout,timeline,render}/**` 只读 import，零改动。
