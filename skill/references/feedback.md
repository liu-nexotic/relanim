# 反馈协议：五个通道与排错（`relanim verify` 打印的就是这个）

> 引擎的**唯一**反馈出口是 `packages/feedback.verify()`（ADR-0014）。
> 原则：**沉默即正确** —— 正常态整行 `ok 4e`（约 3 token），只有异常通道才展开。
> 拿到非 `ok` 的输出时，按前缀定位：`C` 语法 · `L` 几何 · `T` 时间 · `K` 断言 · `D` 差异。

| 前缀 | 通道 | 正常 | 异常上限 | 管什么 |
|:---|:---|:---|:---|:---|
| `C` | 编译诊断 | `ok` 1 tok | 150 tok | 语法/类型/引用/绝对坐标 |
| `L` | 布局快照 | `ok 4e` 2 tok | 200 tok | 求解状态、冲突、拥挤、声明↔实际不符 |
| `T` | 时间轴审计 | `ok` 4 tok | 150 tok | 轨道越界、被裁剪、无实体命中 |
| `K` | 断言验证 | `ok 2` 2 tok | 300 tok | `checks[]` 失败，点名实体 |
| `D` | 差异协议 | `-` 1 tok | 50 tok | JSON Patch（给了 `--prev` 才出现）：≤30 tok 内联，否则一行指针 |

五通道正常态合计 **10 tok**（实测，`npm run feedback:meter`）。**看完就改，别重发全文。**

## 真实输出示例（照这个读）

```
ok 4e                                            ← 全绿，4 个实体，不需要任何解释
```

```
C: entities[1]/type[item1]: 未知实体类型「box」
relations[1]/target[item1]: 引用「nope」悬空（r-below）
scene/entities[2]/style/x: 禁用键「x」带数值 320 —— DSL 里出现绝对坐标即 bug
```
读法：`路径[实体id]: 原因`。**改 `type` 为闭集内的名字**；**补上被引用的实体或删掉这条关系**；
**删掉 `x`**（要"在左边"就写 `relative_to direction:"left"`）。

```
L: relaxed · conflict=[r-conflict-1,r-conflict-2] box-a/box-b
```
读法：两条 `required` 打架，涉及 `box-a`/`box-b`。**把其中一条的 `strength` 降成 `strong` 或改方向**。

```
L: ok · r-below: relative_to 缺少 target/region → 跳过
```
读法：这条关系没被翻译成约束（缺 `target`/`region`）。不致命，但布局不按你想的走。

```
L: ok · cardA/cardB 期望 L 实际 O
```
读法：你声明了 cardA 在 cardB 左边，实际**重叠**了。**改声明**（加 `gap`、降强度或换方向），不要试图改坐标。

```
T: 4e 3t 0.8s · ~#2: start+duration=1.2 超出 duration=0.8，已裁剪
```
读法：轨道被 `duration` 裁掉了。**要么延长 `duration`，要么把 `start` 提前**。

```
K: gap min_gap item1/item2: 间隙不足 900：item1→item2=24
```
读法：断言 `gap` 失败，涉及这两个实体，实际间隙 24。**改断言期望值，或改关系的 `gap`**（断言是自定的静态上限）。

```
D: [{"op":"replace","path":"/relations/1/params/direction","value":"below"}]
```
读法：相对上一版的**最小改动**。用 `relanim patch <dir> --patch p.json` 落盘，**不要重写整份 scene**。

```
D: 4 ops → /tmp/s1/patch.json
```
读法：改动较大（补丁 >30 tok），**不再输出一段不可解析的叙述**，而是把补丁写进该文件
（缺省 `<dir>/patch.json`，可用 `--patch-out <path>` 改）。**读这个文件**当补丁，
再 `relanim patch <dir> --patch /tmp/s1/patch.json` 落盘 —— 两处输出形式一样能用。

## 标准修法循环（每轮只花几 token）

1. 改一个东西 → `relanim verify <dir>`
2. 输出是 `ok Ne` → `relanim compile <dir> -o out.html`
3. 输出带前缀 → 按上表改**声明**，再 verify
4. 要对比上一版 → `relanim verify <dir> --prev <旧scene.json>`

## 看片 / 截图：**先 `pause()`，再 `seek(t)`**

`out.html` 默认**自动播放**（`compile --no-autoplay` 可关），且时间轴 `loop`，
推进靠 `requestAnimationFrame`。所以：

```js
window.relanim.seek(1.2);   // ❌ 下一帧 rAF 就把 t 推过终点并绕回 0
window.relanim.pause();     // ✅ 先停
window.relanim.seek(1.2);   //    再定位 —— DOM 会停在这一帧
```

`seek(t)` 后**立刻截图**（DOM 快照或光栅化）会抓到"绕回后的第 0 帧"，
看起来像"渲染全空"—— 那是**假象，不是渲染失败**（`ui-01` 因此误判过一次）。

要静态帧文件就走 Node 侧：`relanim export <dir> --format svg --at 1.2 -o f.svg`
（`renderFrameSVG(t)` 是纯函数，不经过 rAF，没有这个坑）。

## 五通道全绿，但图看起来不对：VLM 渲染验收

`verify` 只检查 `scene.json` **声明过**的关系；它不会告诉你"图上某条线根本看不见"
（鹈鹕测试里 16 道闸门全绿，竖直 `line` 仍被画成 2px 点）。在 relanim 仓库里可以额外跑：

```bash
cp vlm.config.example.json vlm.config.json   # 填 baseURL / model；key 建议走环境变量
npm run vlm:check -- <scene-dir>             # 需要一个 OpenAI 兼容的视觉端点（本地或云端皆可）
npm run vlm:check -- <scene-dir> --json      # 机器可读（npm 的横幅会混进 stdout，脚本里用 `npm run -s`）
```

端点用 CLI 参数、环境变量或 `vlm.config.json` 指定，优先级依次升高；没有配置会直接报错（不给隐式默认）。
`managed=yes` 只在端点位于本机且显式开启管理时成立 —— **远端端点永远不会被起停**。

本地端点可以交给技能按需拉起：在 `vlm.config.json` 写 `localStart`
（Windows 例：`C:\ai\vl-server\start-vl.cmd`；Linux 例：`vl start`），然后
`relanim vlm <dir>`。服务端闲置 `VLM_IDLE_SECONDS`（默认 120s）后自动退出，释放显存；
`/health` 探活不算活动。详见 ADR-0027。

它把渲染帧交给 VLM 只做**读字/给框**，左右/上下/等高由代码做序数比较。
全通过只打一行（`VLM OK 1/1 scenes · 9/9 claims`）；失败才逐条展开。
**它不在 `npm run check` 里**：需要外部服务，违反"check 与网络解耦"。
局限：同类型多个形状无法区分谁是谁，`arrow`/`chart`/`progress` 不可锚定；
覆盖率与检出率见 `私有研究记录/2026-12-06-vlm-render-verification.md`。

## 逃生口

- `--verbose`：不做 token 预算截断，输出全量（**只给人看**，别拿去当模型输入）。
- `relanim layout <dir> --matrix`：实际矩阵 vs 声明期望矩阵并排，几何问题的放大镜。
- 断言失败只在 `K:` 报，几何只在 `L:` 报 —— 同一个问题不会出现在两个通道（设计如此）。
