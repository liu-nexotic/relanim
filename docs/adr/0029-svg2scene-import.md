# ADR-0029：`svg2scene` —— 手写 SVG 概念图的注解导入

- 状态：**accepted**
- 日期：2026-12-07
- 相关：ADR-0028（connects）、ADR-0004（DSL 格式）、ADR-0016（技能打包）

## 1. 背景

"手写 SVG 概念图 → relanim 场景"目前是**两条独立产线**：作者先在 SVG 里摆绝对坐标，
再在 scene.json 里重新声明一遍关系，两份产物会漂移（拓扑框图与首版动画的差距即实例）。

方案 2a：**约定驱动导入**。手写 SVG 里用 `data-*` 属性标注实体与关系，
`svg2scene` 做确定性映射；**只读声明、忽略坐标**——布局仍由关系代数求解。

## 2. 决定

### 2.1 注解约定（SVG 侧）

```svg
<svg data-canvas="16:9" data-theme="neon-night" data-title="示例">
  <g data-ent="soc" data-type="badge" data-text="MT7988A"
     data-tone="primary" data-region="left" data-tags="chip">
    <!-- 视觉内容随意；x/y/width/height 一律忽略 -->
  </g>
  <g data-rel='{"primitive":"relative_to","subject":"soc","target":"title",
                "params":{"direction":"below","gap":"xl"}}'/>
</svg>
```

| 属性 | 作用 |
|:---|:---|
| `data-ent` | 实体 id（`^[a-z][a-z0-9_-]*$`，唯一）；缺省的图形视为装饰，忽略 |
| `data-type` | 12 种 type 之一；缺省按标签推断（text/rect/circle/polygon/line/image） |
| `data-text` / `data-tone` / `data-src` / `data-orientation` / `data-head` / `data-children` / `data-fit` | 写入 `content.*` |
| `data-style` | JSON 对象 → `style` |
| `data-region` / `data-tags` / `data-hidden` | `region` / `tags` / `hidden` |
| `data-rel` | JSON 对象 → 一条关系（原语 + subject/target/subjects + params） |

### 2.2 产物（CLI 侧）

```
node packages/cli/bin/svg2scene.mjs <input.svg> [--out <dir>]
# → <out>/scene.json + <out>/timeline.json
# → `svg2scene OK <Ne> <Nr> → <dir>`
```

- `--out` 缺省：`<svg 同目录>/<文件名>-scene/`。
- 起步时间轴自动生成：实体按声明顺序错峰 `enter`（0.25s），连线 subject 用 `draw`（0.6s）。
- 注解错误（悬空 subject/target、`from`/`to` 无效、id 非法/重复、无实体、>12 实体）
  → 退出码 1 并逐条列出，不产出半成品。

### 2.3 验证

新增第 19 道闸门 `scripts/svg2scene-verify.mjs`（接进 `npm run check`）：

| # | 断言 |
|:--|:---|
| A | 样例 `docs/svg2scene/annotated.svg` 导入：0 注解错误、11 实体、17 关系、4 条 connects、canvas/theme 透传、timeline 轨道数 = 实体数 |
| B | 产物 `compile` status=ok，每条 connects 都有折线，`w1` 端点贴 `soc.right` / `rtl.left` |
| C | 负向对照：悬空 target 必须报错 |
| D | 负向对照：无实体必须报错 |

## 3. 后果

- **正面**：手写概念图成为场景的"源码注释版"——改图即改声明；坐标不再是两套真相。
  配合 ADR-0028，连线在图里画成折线，导入后由 `connects` 重建。
- **边界**：
  - 只映射**声明**。图上画的几何位置不会复刻，布局由求解器决定（可能和手绘排版不同，
    这是"关系代数"的固有语义，不是缺陷）。
  - 不做坐标反推（方案 2b）：手绘图的"看起来对齐"未必是真正想要的关系，
    机器反推会放大噪声；要不要 2b 需另立 ADR。
  - 装饰图形（无 `data-ent`）被忽略；导入后场景只含"有语义"的元素。

## 4. 备选方案

| 方案 | 为什么没选 |
|:---|:---|
| 坐标反推（2b） | 噪声大、需要漂移报告与人工确认；约定驱动先落地更稳 |
| 解析 SVG 的 `<text>` 内容自动取文字 | 中文/多行/字体子集解析不稳；`data-text` 显式声明更可靠 |
| 直接输出编译产物而非 scene/timeline | 失去可迭代性（verify/patch/compile 都依赖源文件） |

## 5. 回滚

删除 `packages/cli/bin/svg2scene.mjs`、`docs/svg2scene/`、`scripts/svg2scene-verify.mjs`，
并从 `package.json` 的 `scripts` 与 `check` 链里移除对应条目即可。运行时引擎（布局/渲染/时间轴）
不依赖该命令。
