# ADR-0032：源覆盖率 —— 未注解图形必须显式豁免（coverage）

- 状态：**accepted**
- 日期：2026-12-07
- 会话：ranim-18
- 模型：amr-link/qwen4-max
- 相关：ADR-0029（注解导入）、ADR-0030（storyboard 摄取）、ADR-0031（保真度口径）

## 1. 背景

真实回归（RG topology）暴露盲区：源拓扑有 5 条连线，注解夹具只声明了 2 条
（受实体 ≤12 上限所迫删减），最终动画缺 3 条线。但 **fidelity 全绿** ——
因为它只验"声明了什么"，源 SVG 里未注解的图形按 ADR-0029 语义被当作装饰静默忽略。

"源里画了、场景没声明、最终动画不会画"这种**完整性缺口**没有任何检查抓得住。
VLM 感知验收（ADR-0023）理论上能发现，但它依赖端点在线、且不是确定性口径。

## 2. 决定

### 2.1 摄取侧：记录未注解可见图形

`svg2scene --mode storyboard` 在树扫描时同时收集**未注解的可见图形**，
写进 `meta.source.geometry.unannotated[]`（`{tag, bbox}`，viewBox 坐标）：

- 范围：rect/circle/ellipse/line/polyline/polygon/path/text/image。
- **祖先带 `data-ent` 的内部视觉内容不算**（ADR-0029：实体内部随意）。
- 可见性口径（SVG 缺省语义）：缺省 fill=黑（未写 fill 的形状可见）；
  stroke 缺省 none（未写 stroke 即无描边）；line/polyline 无面积只有描边才算；
  `fill="none"` 且无描边、`fill-opacity="0"`、`stroke-opacity="0"` 不可见。
- **`data-decor="true"` 显式豁免**：装饰（边框、底纹、图例线）必须作者标注，不许静默。
- **只记不报错**：导入仍成功（可先看差距再补注解），判红交给 fidelity。

declarative 模式不收集（几何本来就不算数，ADR-0029 语义不变）。

### 2.2 验收侧：coverage 口径

`fidelity` / `frameFidelity` 增加第五个量：

| 量 | 口径 | 阈值 |
|:---|:---|:---|
| `coverage` | `unannotated.length === 0 ? 1 : 0` | = 1（硬契约，不可覆盖） |

- 非空即判红，逐条点名 `tag@x,y,w,h`（≤5 条 + 省略号，异常预算内）。
- 反馈提示修复路径：`装饰标 data-decor="true"`。
- 这是**硬契约**而非可调阈值：分镜契约 = 最终动画必须呈现源里画的一切，
  要么注解成实体，要么显式声明是装饰。没有"默认忽略"的第三条路。

### 2.3 与实体上限的关系

实体上限 12→24（ADR-0033，本 ADR 的直接动因：真实拓扑 13 实体被上限所迫删减）。
源图形仍超过上限时：装饰标 `data-decor`，或拆场景。**不许**为凑上限静默丢弃可见内容 ——
coverage 会抓住这种行为（本次事故的直接根因）。

## 3. 后果

- **正面**："没画完"从感知问题变成机械可查；缺线/缺框在导入后第一时间点名。
- **负面 / 代价**：真实手绘源通常带装饰（边框/底纹），作者须补 `data-decor` 标注
  （一次性成本，且标注本身是溯源信息）。
- **不做**：自动猜测"哪些是装饰"（违背显式契约）；把上限调大（另行决策，与本 ADR 无关）。

## 4. 回滚

删除摄取侧 unannotated 收集与 fidelity 的 coverage 分支；`unannotated` 为
schema 可选字段，旧场景不受影响。第 20 道闸门 G 组随之移除。