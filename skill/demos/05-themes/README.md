# 05-themes —— 只换主题，不碰 DSL

同一份 `scene.json` / `timeline.json`（与 `01-relations` 相同），三套主题编译出三份不同的 HTML：

```bash
relanim compile skill/demos/05-themes -o out-paper.html --theme paper-light
relanim compile skill/demos/05-themes -o out-neon.html  --theme neon-night
relanim compile skill/demos/05-themes -o out-mono.html  --theme mono-print
relanim compile skill/demos/05-themes -o out-dark.html
```

| 主题 | 变化 |
|:---|:---|
| （缺省 `relanim-dark`） | 深蓝底、亮字 |
| `paper-light` | 米白底、深字、衬线 |
| `neon-night` | 近黑底、霓虹紫青、投影更重 |
| `mono-print` | 纯白底、零圆角、零阴影 |

**关键点**：场景里只有颜色 token（`"fill": "accent"`），主题文件才把它们变成具体色值。
所以"换个风格"永远不需要改 DSL —— 这正是分层（场景层 / 渲染层）的收益。

验证三份 HTML 确实不同：

```bash
md5sum out-*.html
```
