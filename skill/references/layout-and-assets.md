# 构图原型与素材丰富度规范（Layout & Assets）

> **职责**：解决产物「满屏同款方框、每镜构图雷同、缺乏真实质感」问题。
> 与 [art-direction.md](art-direction.md)（画质与审美红线）、[choreography.md](choreography.md)（动效节奏）、[creative-prompts.md](creative-prompts.md)（类别路由与提示词卡）、[cover-and-delivery.md](cover-and-delivery.md)（字幕安全区与双比例封面）配套使用。

---

## 1. 六大构图原型（Layout Archetypes）

在 `storyboard.json` 每镜中声明 `"layout": "<名>"`，`relanim plan` 会生成对应空间结构的骨架 SVG（自动避让 `safe_area_bottom`）：

| 原型 | 适用信息 | 空间结构 | 推荐异构组件组合 | 主次面积比 |
|:---|:---|:---|:---|:---|
| `hero` | 开场封面、章节转场、收尾总结 | 偏置大主视觉 + 醒目大标题与副标（或居中主视觉） | 主 `image` / `data-preserve` 矢量 + `text` 主副标 + 1 个轻量状态 `badge` | 主视觉占内容区 40%–55% |
| `split` | 方案对比、新旧纠偏、前后实测 | 左右对称双栏 + 中央关系箭头/间距 | 双 `card`（`align: "left"` + `Key: Value`）+ 对比 `arrow` / 差异 `badge` | 左右严格等宽等高 |
| `hub` | 芯片总线、系统拓扑、中心辐射 | 中心主控节点（`focus` 或首实体）+ 外围放射分布 | 中心 `card`/`icon`/`data-preserve` + 外围端口 `badge` + `flow: true` 放射 `arrow` | 中心节点 ≥ 1.4× 外围卡 |
| `annotated` | 硬件实拍拆解、面板接口标注、UI 解读 | 左侧/主区大图占约 60% + 右侧竖列说明卡 | 高清 `image` + 2–4 张短语 Callout `card` + 细引线 `arrow`/`line` | 主图 ≥ 2.5× 单张标注卡 |
| `dashboard` | 性能跑分、KPI 汇报、参数总览 | 上行 2–3 张紧凑 KPI 卡 + 下行宽幅图表/进度面板 | 顶部 `card`（带 `icon`）+ 底部 `chart` / `progress` 横向对照 | 面板与 KPI 明确分带 |
| `stack` | 分层协议栈、处理流水线、步骤 SOP | 自上而下 2–3 条横向宽泳道 + 跨层箭头 | 横向分层 `rect`/`card` + 节点 `icon` + 纵向 `flow: true` 箭头 | 泳道等宽、高度随内容收紧 |

### 跨镜轮换纪律

- **相邻两镜禁止使用同一 `layout`**（`relanim plan` 会对连续重复发出 `⚠` 提示）；
- 典型叙事曲线：`hero`（破题）→ `annotated`/`hub`（全貌）→ `dashboard`/`split`/`stack`（深挖论证）→ `hero`（收尾）；
- 即使同属 `dashboard` 或 `split` 的相邻主题，也应通过插入 `annotated`/`hub` 或切换主次侧边打破视觉疲劳。

---

## 2. 素材丰富度与异构组件配额

**硬原则**：禁止出现「超过 3 个主体且全都是同款 `badge` 文字框」的干瘪画面。每镜至少混搭 **2–3 类异构视觉组件**：

| 镜头类型 | 必备主体素材（至少选 2–3 项） | 避免的平庸写法 |
|:---|:---|:---|
| 产品 / 硬件镜 | 实拍 `image`（或无图时的 `data-preserve` 结构示意）+ 硬件 `icon` + 引线 Callout | 用几个纯文字矩形代替主板和面板 |
| 架构 / 拓扑镜 | `data-preserve` 定制矢量节点或分层底框 + 内置 `icon` + `flow: true` 连线 | 无方向感、无层次的方块堆砌 |
| 数据 / 性能镜 | 带 `icon` 的 KPI `card`（`align: "left"`）+ `chart`（柱/折/饼）或 `progress` | 把一堆数字平铺成纯文本段落 |
| 概念 / 对比镜 | 语义 `variant` 分层（`solid`/`card` 主角 + `tinted`/`outline` 配角）+ 状态 `icon` + `arrow` 对比关系 | 两边样式完全一样，看不出结论偏向 |

### 文字瘦身（防“念稿PPT”）

- 卡片标题 ≤ 12 汉字，单条 `lines` 尽量 ≤ 20 字符；
- 参数与跑分统一拆为 `Key: Value`（触发渲染层自动 `<tspan>` 轻重对比）；
- 完整长句交给旁白 `narration` 与底部字幕，画面只留关键词、结构与数字锚点。

---

## 3. 自包含精细矢量（`data-preserve="true"`）绘制配方

当缺少实拍图但需要高辨识度主体视觉时，用 `<g data-preserve="true">` 内联绘制**与当前主题同色系、风格克制**的矢量示意图：

1. **视觉一致性**：
   - 描边统一 `stroke-width="2"`（辅助刻线 `1.2`），`stroke-linecap="round"`，`stroke-linejoin="round"`；
   - 主体填充仅用主题中性底色或低透明度语义色（`0.08–0.18`），关键接口/焦点用主题强调色描边或小圆点标示；
   - 禁止写入 `<script>`、`on*` 事件属性、外链 `<image>` 或高饱和撞色块。
2. **常用领域图元清单**：
   - **芯片封装**：圆角方框 + 四周等距引脚短线 + 中心丝印字标 + 角标缺口圆点；
   - **光模块 / 端口面板**：外框 + 并排 RJ45/SFP+ 金属笼腔轮廓 + 指示灯小圆点；
   - **信号波形 / 吞吐曲线**：浅色坐标轴格线 + 平滑三次贝塞尔曲线 + 峰值锚点圆环；
   - **多层板卡 / 散热片**：微偏移叠加平行圆角矩形 + 细排栅格线表达立体厚度。

---

## 4. 外部素材收集 Brief 模板

需要用户补拍实拍图、检索官方图或交给生图工具准备素材时，先输出以下结构化需求单：

```markdown
- 目标镜头：`scXX-xxxx`（构图原型：`annotated` / `hero`）
- 素材用途：主视觉 / 面板特写 / 背景示意
- 画面内容：<主体名称、拍摄角度（正视/俯拍/45°）、需清晰展示的部件>
- 规格门槛：长边 ≥ 1000px（局部特写宽 ≥ 800px），无水印、无 UI 截图边、无多余杂物背景
- 底色适配：纯白/浅灰底（配 `datasheet-light` / `paper-light`）或 深色棚拍底（配 `relanim-dark` / `neon-night`）
- 裁切与比例：建议宽高比 `<如 16:9 / 4:3 / 3:2>`，主体居中并留约 10% 外边距
```

---

## 5. 字幕安全区规避硬红线

所有含配音/字幕的 `1920×1080` 镜头统一锁死底部 `130px`（`y > 950`）为字幕专属带，内容实体、连线绕行与图例脚注须控制在 **`y ≤ 930`**（双行字幕 `y ≤ 880`），并经 `relanim fidelity --final --fit --subtitle-safe` 机械验收，细则见 [cover-and-delivery.md](cover-and-delivery.md)。
