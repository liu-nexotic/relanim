# ADR-0037: 纯文字与 badge 估宽按字符类别与字重分档

- 状态：accepted
- 日期：2026-12-25
- 会话：antigravity
- 模型：Gemini Hydrogen (Medium)

## 背景

在 T-052 实测中发现，`packages/layout/src/units.mjs` 的 `charWidth` 对非 CJK / 非空格字符一律按 `0.55em` 估算，且 `textWidth` 不区分 `style.weight`。在无衬线系统字体（Segoe UI / Noto Sans）下，大写字母（尤其是 `M`/`W`）、数字和 `bold` 字重实际渲染宽度可达 `0.65–0.85em`。这导致诸如 `"MT7988A"`（`font_size: "lg"`，`bold`）在 `badge` 中仅估宽 `132.1px`（文本 `100.1px` + 左右留白 `32px`），实渲时文字溢出边框。

由于修改 `units.mjs` 的固有尺寸计算会影响 declarative 模式下 `text` 与 `badge` 的布局坐标，进而改变 `scripts/snapshots/scenes.json` 中的回归快照，需要通过 ADR 明确方案并同步更新基准快照。

## 候选方案

| 方案 | 优点 | 缺点 |
|:---|:---|:---|
| A. 字符类别分档 + 字重系数（ASCII 宽大写 `M/W` 0.82em、其余 `A-Z` 0.68em、数字 `0-9` 0.58em、其余 0.55em；`medium` ×1.05、`bold` ×1.12） | 零外部依赖、纯确定性、对中文及 `regular` 文本扰动极小，精准覆盖全大写+数字+粗体溢出场景 | 仍为启发式均值，极端窄/宽小写串（如全 `i` 或全 `m`）存在小幅误差 |
| B. 完整 ASCII 95 字符字宽表 + 字重系数 | 对任意英文串比例更精确 | 需绑定特定字体度量表、维护成本高，且无法在无字体环境的纯布局层保证跨平台逐像素一致 |

## 决定

采用**方案 A**：在 `packages/layout/src/units.mjs` 中对 `charWidth` 增设 ASCII 宽大写（`M`/`W`: `0.82em`）、其余大写（`A-Z`: `0.68em`）、数字（`0-9`: `0.58em`）分档；`textWidth(text, fontSize, weight)` 引入 `WEIGHT_WIDTH_FACTOR`（`light`/`regular`: `1.0`，`medium`: `1.05`，`bold`: `1.12`）；`entitySize` 计算 `badge` 标题宽时，`variant: "card"` 视同 `"bold"`（与 `svg.mjs` `Math.max(weight, 700)` 保持一致），副行固定按 `"regular"` 计算。

## 理由

1. **保持零外部字体依赖与跨平台确定性**：布局层不引入浏览器或系统字体度量（延续 ADR-0007 / ADR-0009 确定性原则）。
2. **与渲染层字重语义对齐**：`svg.mjs` 对 `card` 变体标题强制加粗（`>= 700`），而 `subtitle`/`lines` 固定 `400`，估宽与渲染对称可避免多余空白或溢出。
3. **影响可控**：仅修正明显的粗体/大写/数字偏小问题，中文与常规小写文本基本不变。

## 后果

- 正面：`"MT7988A"` (`lg`, `bold`) `badge` 估宽由 `132.1px` 提升至 `163.0px`，不再溢出；`render-types.mjs` 新增回归断言守住底线。
- 负面 / 需要接受的代价：declarative 模式下含大写拉丁/数字/粗体 `text`/`badge` 的场景快照发生预期内的尺寸变化，需执行 `npm run regression:verify -- --update` 并更新 `scripts/svg2scene-verify.mjs` K4c 预期值。
- 后续需要做的事：无；keyframe 模式下带子形状的实体仍优先取 `bboxSource: "shape"`（ADR-0036 / T-052）。

## 回滚

还原 `packages/layout/src/units.mjs`、`scripts/render-types.mjs`、`scripts/svg2scene-verify.mjs` 与 `scripts/snapshots/scenes.json` 至修改前提交即可，无数据结构或 schema 变更。
