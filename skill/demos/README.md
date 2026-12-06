# skill/demos —— 每个能力一个最小可跑示例

每个目录 = 一个可编译场景（`scene.json` + `timeline.json`）+ `expect.txt`（`relanim verify` 的**期望输出**，逐字比对）。

| 目录 | 演示的能力 | 关注 `references/` |
|:---|:---|:---|
| `01-relations/` | 关系摆位：`relative_to` / `centered` / `aligned` / 区域槽 | `relations.md` |
| `02-actions/` | 11 个动作与缓动：`draw` / `typewrite` / `fade` / `enter` / `scale` / `rotate` / `color` / `move` / `emphasize` / `exit` | `actions.md` |
| `03-checks/` | 五类静态断言：`no_overlap` / `min_gap` / `within` / `contains` / `density` | `scene.md` |
| `04-regions/` | 区域槽 + `distributed` + `radial`（极坐标环绕） | `relations.md` |
| `05-themes/` | 同一份 DSL 换 3 套主题（**DSL 一个字不改**） | `templates.md` |

跑一遍：

```bash
for d in skill/demos/*/; do
  relanim verify "$d" && relanim compile "$d" -o "${d}out.html"
done
```

`npm run skill:verify` 会自动做同样的比对（含 `expect.txt` 逐字节断言）。
