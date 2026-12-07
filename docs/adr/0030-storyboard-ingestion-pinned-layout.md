# ADR-0030：storyboard 精确摄取与 pinned 布局（L4-A）

- 状态：**accepted**
- 日期：2026-12-07
- 会话：ranim-18
- 模型：amr-link/qwen4-max
- 相关：ADR-0029（svg2scene 注解导入）、ADR-0028（connects）、ADR-0007（约束求解）、ADR-0031（保真度口径）

## 1. 背景

ADR-0029 的 `svg2scene` 只映射**声明**、忽略几何：手绘分镜画在哪不影响产物，
布局由关系代数求解。这在"概念图 → 动画"场景是对的，但 RG-EG310XS-E 这类
**逐帧分镜**需求要求最终动画与手绘 SVG **几何一致**（L4-A）：分镜就是几何事实源，
求解器不得移动它。

两条路线：
- **L4-A（本 ADR）**：几何级精确 —— 摄取源 bbox，pinned 布局直接采用，保真度按几何关系度量。
- **L4-B（不做）**：像素级复刻 —— 把 SVG 当渲染底图逐像素比对。与"关系代数"架构方向相反，
  且引入浏览器/像素链路（违反 ADR-0019 的取舍），明确不做。

## 2. 决定

### 2.1 双模式

`svg2scene --mode declarative|storyboard`（缺省 declarative，行为与 ADR-0029 逐字节兼容）：

| | declarative | storyboard |
|:---|:---|:---|
| 几何属性 | 忽略 | **精确摄取**（viewBox / 嵌套 transform / 形状 / path） |
| 布局 | 关系代数求解 | **pinned**：源 bbox 是事实，跳过求解/分离/钳制/拥挤 |
| 关系 | 约束 | **验证 + 溯源**（保真度按关系满足率度量，见 ADR-0031） |
| 文字 bbox | 不需要 | **必须精确**（见 §2.3） |

### 2.2 几何摄取（精确，不支持即显式报错）

- `viewBox`：必需；`min-x/min-y` 从所有坐标扣除；宽高比必须与 `data-canvas` 一致（±1e-3）。
- 嵌套 `transform`：栈式树扫描累积祖先矩阵（translate/scale/rotate/matrix）；
  `skewX/skewY` 等不支持 → 报错要求 `data-bbox`。
- 形状：rect/circle/ellipse/line/polygon/polyline/image 按属性算局部 bbox，再乘累积矩阵。
- `path`：M/L/H/V/C/S/Q/T/Z 解析为绝对段；直线取端点、曲线 64 步采样求 bbox
  （确定性，误差 <0.1px 量级）；**A 弧等不支持 → 显式报错**。
- `connects` 源折线：polyline/path 的点列进 `geometry.entities[id].wire`；
  `data-wire="x1,y1 x2,y2 …"` 显式优先。pinned 布局有 wire 用 wire，无则按端点派生。
- `data-bbox="x y w h"`：**最终用户坐标**（含全部 transform 的结果），不再叠加矩阵。

### 2.3 文字精确契约（不接受自动近似）

文字实体（`type:"text"`，及含文字的 badge）的 bbox **必须**来自：
1. `data-bbox`（作者显式标注），或
2. 文字转成 `<path>` 轮廓（按 path 精确摄取）。

**不做**字体度量近似 / HarfBuzz 估算 / 自动 guess。缺 bbox → `text-bbox-unresolved` 报错，
导入失败（退出码 1）。理由：中文/多行/字体子集的自动度量不稳，近似会静默漂移，
违背"几何级精确"目标。未来若要接精确字体测量，另开 ADR。

### 2.4 零坐标豁免（AGENTS.md §2.3）

`scene.json` 的**实体层仍零坐标**：`entities[]` 不含任何 x/y/w/h。
源几何只存在于 `meta.source.geometry.entities[id].bbox`（`[x,y,w,h]` 数组，viewBox 坐标）
—— 这是**源溯源数据**，不是 DSL 声明坐标。`verify-dsl` 的禁用键扫描只针对
`x/y/w/h/px…` 键名，bbox 数组不触发；schema 用 `sourceEntityGeom` 显式约束其形状。
此豁免仅限 `meta.source.geometry`，实体层/关系层零坐标不变。

### 2.5 产物与溯源

```
<out>/scene.json            # meta.source{kind,path,sha256,viewBox,geometry} + meta.layout{mode:"storyboard",fidelity}
<out>/timeline.json         # 起步时间轴（同 declarative）
<out>/source.geometry.json  # 与 scene.meta.source.geometry 逐字节一致（独立可读）
```

- `sha256`：源 SVG 全文哈希。`svg2scene --check` 比对当前 SVG 与 scene 记录的哈希，
  不一致 → `source drift` 退出码 1（防止"改了图忘了重导入"）。
- `z`：实体声明序（渲染 z-order 依据）。
- `derived:true`：仅 connects subject 允许无源 bbox（几何由端点派生）。

### 2.6 pinned 布局

`packages/layout/src/pipeline.mjs` 的 `compileStoryboard`：
- 源 bbox × (canvas / viewBox) 缩放 → `boxes`，**不经过 Kiwi / 碰撞分离 / 安全区钳制 / 拥挤控制**。
- `connects`：有 `wire` 用源折线；否则按 `from/to` 端点 + `autoSide`/`elbowPoints` 派生（同 ADR-0028）。
- 缺源 bbox 的非连线实体 → `status:"unsat"` + 诊断点名。
- `checks` 只报告、不移动（保真度由 ADR-0031 的 `fidelity` 独立度量）。

## 3. 后果

- **正面**：手绘分镜成为几何事实源；改图 → `--check` 立刻暴露漂移；最终动画与分镜几何一致。
- **负面 / 代价**：
  - storyboard 模式放弃求解器的自动排布能力（这是意图：分镜已排好）。
  - 文字必须显式给 bbox 或转 path，作者负担略增（换取精确）。
  - path 曲线 bbox 是采样近似（64 步），非解析极值；误差 <0.1px，对几何级保真足够。
- **后续**：L4-B（像素复刻）不做；精确字体测量若需要另开 ADR。

## 4. 备选方案

| 方案 | 为什么没选 |
|:---|:---|
| L4-B 像素级复刻 | 与关系代数架构相反；引入浏览器/像素链路（ADR-0019 取舍） |
| 文字自动近似 bbox | 中文/字体子集不稳，静默漂移违背精确目标 |
| 把源坐标写进 entities[] | 破坏零坐标硬规则；溯源数据应隔离在 meta.source |
| 求解器加"锁定"约束 | Kiwi 锁定仍会经分离/钳制后处理移动；pinned 分支更干净 |

## 5. 回滚

删除 `compileStoryboard` 分支与 `--mode storyboard`，`svg2scene` 退回 ADR-0029 单模式；
`meta.source`/`meta.layout` 为可选字段，旧场景不受影响。第 20 道闸门随之移除。