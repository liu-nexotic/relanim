# svg2scene —— 手写 SVG 概念图的注解导入

**一句话**：在 SVG 元素上写 `data-ent` / `data-rel`，一条命令变成可 verify / compile 的场景。
只映射**声明**，坐标一律忽略——布局仍由关系代数求解。

```bash
node packages/cli/bin/svg2scene.mjs concept.svg --out scenes/concept
# → svg2scene OK 11e 17r → scenes/concept
# → scenes/concept/scene.json + timeline.json（起步时间轴已生成）
relanim verify scenes/concept && relanim compile scenes/concept -o scenes/concept/out.html
```

## 注解表

根元素：

```svg
<svg data-canvas="16:9" data-theme="neon-night" data-title="示例">
```

实体（任何带 `data-ent` 的元素；内部视觉内容随意）：

| 属性 | 作用 |
|:---|:---|
| `data-ent` | 实体 id，`^[a-z][a-z0-9_-]*$`，场景内唯一 |
| `data-type` | 12 种之一；缺省按标签推断：text/rect/circle/ellipse→circle/polygon/line/image |
| `data-text` | text / badge 必填（也用于其他类型时写入 content.text） |
| `data-tone` | badge 配色 token（primary/accent/warning/success/muted/danger） |
| `data-src` / `data-orientation` / `data-head` / `data-children` / `data-fit` | 对应 `content.*` |
| `data-style` | JSON 对象字符串 → `style`（命名刻度，不写像素） |
| `data-region` / `data-tags` / `data-hidden` | 区域槽位 / 标签组 / 锚点实体 |

关系（一个元素一条）：

```svg
<g data-rel='{"primitive":"relative_to","subject":"soc","target":"title",
              "params":{"direction":"below","gap":"xl"}}'/>
```

- 支持全部 10 个原语，含 `connects`：`{"primitive":"connects","subject":"w1","params":{"from":"soc:right","to":"sfp1:left"}}`
- 引用必须指向已声明实体；悬空、重复 id、非法 JSON、无实体、超过 12 实体 → 退出码 1，逐条报错，不产出半成品。
- 关系元素可以放在实体之前或之后（导入器最后统一校验）。

## 完整示例

`docs/svg2scene/annotated.svg` 是可直接跑的样例（11 实体 / 17 关系 / 4 条连线）。
闸门 `scripts/svg2scene-verify.mjs` 对它有 11 条断言（第 19 道）。

## 注意

- **图上画在哪不算数**：导入后布局由求解器重排，可能和手绘排版不同——这是关系代数的语义。
- 纯装饰图形（没有 `data-ent`）被忽略，不会进入场景。
- 连线折线的端点来自 `connects`，不是 SVG 里的 `<path>`；SVG 里的折线只是给人看的。
