# 视频类别路由与分阶段提示词卡（Creative Prompts）

> **核心流程**：**先识别视频类别 → 套用对应模板组合 → 按 P1→P4 分阶段产出与打磨**，避免一段笼统提示词同时硬扛分镜、美术、动效与校验。
> 配套规范：[layout-and-assets.md](layout-and-assets.md)、[choreography.md](choreography.md)、[art-direction.md](art-direction.md)、[voice-and-sync.md](voice-and-sync.md)、[cover-and-delivery.md](cover-and-delivery.md)。

---

## 1. 视频类别识别与模板路由矩阵

模型接到用户需求后，先判定属于以下哪一类（若为混合类，取占比最高的主类并在局部镜头借用副类原型），再套用对应默认参数：

| 类别 ID | 识别特征 | 默认主题 | 推荐构图轮换（`layout`） | 核心素材策略 | 动效签名 |
|:---|:---|:---|:---|:---|:---|
| `hardware-review` | 路由器/芯片/板卡/拆机/接口/性能实测报告 | `datasheet-light` | `hero → annotated → hub → dashboard → split → hero` | 实拍原图 + `data-preserve` 引脚/封装 + 硬件 `icon` + 左对齐 `Key: Value` 卡 | 聚光特写 + `flow` 链路 + 状态纠偏 |
| `tech-explainer` | 系统架构/协议原理/流程科普/概念拆解 | `relanim-dark` | `hero → stack → hub → split → stack → hero` | `data-preserve` 矢量示意 + 分层泳道 + `icon` 节点 + `arrow` 因果链 | 分层揭幕 + `draw` 因果 + 信号流 |
| `data-report` | Benchmark/跑分榜单/数据解读/多方案对比 | `paper-light` | `hero → dashboard → split → dashboard → hero` | KPI `card` + `chart`（柱/折/饼）+ `progress` + 对比 `badge` | `ease_out_back` 轻弹 KPI + 聚光冠军项 |
| `product-launch` | 产品卖点/功能发布/品牌片头/短节奏标题卡 | `neon-night` | `hero → split → annotated → hero` | 高对比主视觉 + 精炼大字 + 大图标 + 极少文字 | 强错峰节奏 + `typewrite` + 克制推镜 |
| `editorial-brief` | SOP 指南/操作步骤/规范讲解/论文速览 | `mono-print` | `hero → stack → split → hero` | 极简结构卡 + 编号徽章 + 单线箭头 | 沉稳 `ease_out_cubic` + 逐条揭示 |

---

## 2. 分阶段标准提示词卡（复制即用）

### P0 · 类别识别与模板匹配卡（第一步必跑）

```markdown
请先分析我的视频需求，输出【项目风格锁定单】（暂不写代码）：
1. 视频类别：从 `hardware-review | tech-explainer | data-report | product-launch | editorial-brief` 中选定主类（可附副类）并说明理由；
2. 主题与色彩语义：按类别默认主题（可说明是否需覆盖）定义 `palette_semantics`；
3. 构图轮换表：列出预计分镜列表，每镜指定 `layout`（`hero|split|hub|annotated|dashboard|stack`），确保相邻两镜不重复；
4. 素材策略与需求单：注明哪些镜用用户实拍图、哪些用 `data-preserve` 定制矢量、哪些用 32 项内置图标/`chart`/`progress`；若缺实拍图，给出 Brief；
5. 动效签名：本片主用的 2–3 套配方（见 references/choreography.md）与缓动基调；
6. 若含配音，确认双轨文案（`narration` vs `tts_text`）与 `safe_area_bottom: 130`。
```

### P1 · 创意分镜与结构化脚手架卡

```markdown
基于已锁定的【项目风格锁定单】，生成完整 `storyboard.json`：
- 严格遵循 references/storyboard-spec.md 与 references/layout-and-assets.md：
  - 每镜填写 `id`、`goal`、`layout`、`entities`（≤24，唯一小写 id）、`relations`、`cues`、`camera`（可选），以及配音镜的 `narration` + `tts_text`；
  - 异构配额：每镜主体 ≥3 时禁止全是同款 `badge`，须按类别混搭 `image`/`icon`/`chart`/`progress`/`data-preserve`/`arrow(flow:true)`；
  - 相邻两镜 `layout` 不重复；每镜 `focus: true` 至多 1 个；所有 `tone` 均在 `palette_semantics` 登记；
  - 长镜（预计 >8s）至少规划 4 个有效节拍点（间隔 ≤4s），并用 `anchor_text` 标记句界关键词。
- 生成后立即运行 `relanim plan storyboard.json --out <dir>`，修复全部错误，并审阅 Lint `⚠` 提示（重复原型/纯徽章堆砌/节拍稀疏/单一缓动）。
```

### P2 · 关键帧 SVG 美术精修卡

```markdown
请精修 `relanim plan` 生成的 `<dir>/svg/<scene_id>.svg` 关键帧（保持 `data-ent`/`data-rel`/`data-focus` 完整）：
- 遵循 references/art-direction.md 与 references/layout-and-assets.md：
  - 强化主次面积比（主视觉 ≥1.6× 次级卡），卡片高度贴合实际文字行数，杜绝超高空白框；
  - 多行参数卡用 `variant: "card"` + `align: "left"` + `Key: Value` 格式，搭配 32 项权威 `ICON_PATHS` 图标；
  - 无实拍图的核心主体用 `<g data-preserve="true">` 绘制克制单线精细矢量（2px 圆头描边，主题语义色，无外链/脚本）；
  - 底部 `130px`（`y > 950`，建议主体 `y ≤ 920`）严禁放置任何卡片、脚注、图例或连线绕行拐点；所有图片保持原图宽高比且长边达标。
- 完成后运行 `relanim svg2scene <svg> --mode keyframe --out <scene_dir>` + `relanim verify <scene_dir>`。
```

### P3 · 时间轴动效编排卡

```markdown
请按 references/choreography.md 精修 `<scene_dir>/timeline.json`（保留引擎终态中性不变量）：
- 先按五段节拍审查：Establish → Reveal → Connect/Flow → Spotlight → Resolve；
- 至少应用 1–2 套匹配本镜的动效配方（聚光灯切换 / 信号流叙事 / 分层揭幕 / 状态反转 / 仪表盘落点）；
- 按角色分配缓动（容器 `ease_out_cubic`、KPI/徽章 `ease_out_back`、`draw` 用 `ease_out_quad`、`camera`/`move` 用 `ease_in_out_cubic`、`fade`/`color` 用 `ease_in_out_quad`），避免全镜只用一种缓动；
- 确认长镜（>8s）每 2.5–4.0s 有一次有效视觉变化；同屏唯一主焦点；切镜前 `fade` 复原且 `camera` 回拉 `canvas (zoom: 1)`；确认 `camera` 推镜与 `below` 入场不侵占底部 `130px` 字幕安全带。
- 若有配音，运行 `relanim retime <dir> --manifest audio/manifest.json --adelay 0.25 --tail 0.8`，再跑 `relanim fidelity <scene_dir> --final --fit --subtitle-safe`。
```

### P4 · 审美总监抽帧复检卡

```markdown
请结合本镜 `t=0` / 中段 / 终帧截图（及可选 `relanim vlm` 输出）进行 5 维审美审查，每维 1–5 分并定位具体实体 id：
1. **素材丰富度**：是否仍有空框、占位图、纯 `badge` 堆砌、模糊/拉伸图？
2. **构图与留白**：主次对比是否明确、卡高是否贴合、底部 130px 字幕带是否干净？
3. **色彩与层级**：是否符合 60-30-10、同屏高饱和色 ≤3、字阶与 `Key: Value` 清晰？
4. **动效与节奏**：`t=0` 是否干净？长镜有无死帧？虚线有无撕裂？切镜前是否归位？
5. **跨镜一致性**：与上一镜的 `layout` 是否形成变化，同时主题、图标与语义色保持统一？
输出要求：只针对 ≤3 分维度给出**最小局部修改建议**（SVG 局部调整或 `timeline.json` Patch），禁止无故重写整镜。
```

### P5 · 成片 16:9 & 4:3 封面生成提示词卡（Antigravity 优先纳米香蕉）

```markdown
请按 references/cover-and-delivery.md 为本期视频同步生成两张独立构图的高清封面：
- 生成引擎：在 Antigravity（反重力）中**优先调用 `image-generator`（纳米香蕉 / Nano Banana）**分别生成 `16:9` 与 `4:3` 封面；无生图工具时改用 `relanim` SVG 光栅化回退。
- 输入锚点：视频类别（按第 1 节配方）、成片主题配色、本片真实参考图路径（硬件/产品/主板，去水印）、真实结构约束（如纯有线无 Wi-Fi 天线、真实端口数量顺序）、实测核心数字。
- 双比例独立构图（严禁由 16:9 硬裁 4:3）：
  - `16:9`：左 45% 主标题 + 2–3 个高对比胶囊；右 52% 主视觉；四周留 ≥6% 安全边，右下角避开时长角标。
  - `4:3`：上 38% 居中主标题+副标；中 46% 主视觉焦点；下 16% 横排 2–3 个标签；四周留 ≥7% 安全边，右下角避开时长角标。
- 质检红线：生成后逐张打开目检汉字/型号/数值准确性、无水印、无错画硬件特征、无边缘裁切；若文字有轻微变形，改为生无字主视觉底图并叠加清晰矢量文字。
- 输出命名：`<项目名>_封面_16x9.png` 与 `<项目名>_封面_4x3.png`。
```
