# ADR-0008: 渲染主后端选 SVG（+ 单文件 HTML 内联打包）

- 状态：accepted
- 日期：2026-10-17
- 会话：ranim-03
- 模型：deepseek/deepseek-flash
- 取代：—（本条填充索引里 0008 的 proposed 占位）
- 相关：ADR-0006（时间轴纯函数）、ADR-0012（时间轴实现细则）

## 背景

`docs/roadmap.md` 阶段 3 要求"CSS/SVG 主后端 + Canvas 降级 + 单文件 HTML 打包"，
但没说主后端到底是哪一个。`AGENTS.md` §3 的技术栈表把"渲染主后端"标为**待 ADR**，
`docs/adr/README.md` 里 0008 是 proposed 占位。

真正逼迫决策的是两条**验收要求**，它们把候选方案的区别放大了：

1. **帧级可寻址**：渲染器可以任意顺序请求任意 `t`（`docs/design.md` §4）。
   → 渲染必须能"无状态地重建某一帧"，而不是只能向前推移。
2. **模型不看图也要能判断对错**（阶段 4 的五通道反馈）与**可自动断言**。
   → 渲染结果要能被程序检查，而不只是"人能看见"。

## 候选方案

| 方案 | 优点 | 缺点 |
|:---|:---|:---|
| A. HTML/CSS（`div` + `transform`/`opacity`） | 文字排版最自然；浏览器合成器直接加速 | **每一帧的状态散在 DOM 属性里**，抽帧要求"保存/恢复"整页状态；无法在 Node 侧离屏产出一帧；几何/描边/形状表达力弱（需要大量 hack） |
| **B. SVG** | 矢量、形状与文字同构；一帧 = 一棵元素树 = **纯函数输出**；Node 侧不依赖浏览器即可产出（便于回归快照）；DOM 可被 Playwright 直接断言；原生支持 dash（`draw`）/滤镜（`elevation`） | 元素多时 DOM 开销高于 canvas；文本换行要自己做 |
| C. Canvas 2D | 万级图元性能最好；像素级可断言 | **拿不到结构化 DOM**，"Node 抽帧 ≡ 浏览器抽帧"这类逐字节断言做不了；文本度量依赖具体浏览器；分辨率/DPR 处理是额外复杂度 |
| D. WebGL / WebGPU | 上限最高 | 需要自建 2D 渲染栈（文本、描边、圆角），对 ≤12 实体/场景是巨大浪费 |

## 决定

**选 B：SVG 作为主后端。** 具体形态三条：

1. **一帧 = 纯函数**：`entityElement(骨架项, sample(t), 主题) → 元素树`（纯数据）。
   Node 用 `toSvgString` 序列化成字符串，浏览器用 `mountElement` 挂成 DOM ——
   **同一份实现**，不存在"Node 一套、浏览器一套"。
2. **CSS 只做页面装饰**（居中、缩放、配色），不承担任何动画状态。
   动画属性一律走 `sample(t)` → SVG 属性。
3. **单文件 HTML 的打包形态**：把 `packages/timeline/src/runtime.mjs` 与
   `packages/render/src/svg.mjs` 的**源文件本身**去掉 `export ` 后内联进
   **经典 `<script>`**（不是 `type="module"`），载荷是纯 JSON
   （`program` / `skeleton` / `theme`）。

   - 为什么不用 `type="module"`：Chromium 在 `file://` 下会以 CORS 拒绝执行 module 脚本，
     而"双击打开这个文件"正是本产物的主要用法，也是 Playwright 的加载方式。
   - 为什么内联源文件而不是重新写一份浏览器版：**防止两套渲染实现漂移**。
     `html.mjs` 里有一条断言：被内联的文件若含 `import` 或 `</script` 就直接报错。

## 理由

1. **验收项直接落在这条选择上**。`scripts/render-verify.mjs` 能把
   "浏览器序列化出的 SVG" 与 "Node 侧 `renderFrameSVG(t)`" **归一化后逐字节比对**，
   这是 SVG 独有的能力（方案 A/C 都做不到）。同一条闸门顺带证明了
   "Node 抽帧 = 浏览器播放"，这是"帧级可寻址"在渲染侧的落点。
2. **无需第三方渲染器**。布局层只引入了 `kiwi.js`；渲染层**零新依赖**
   （Playwright 走本机全局安装，不进 `package.json`，见 §后果）。
3. **性能余量巨大**：实测 30 实体 1080p 下"整帧重建"平均 **0.19ms/帧**
   （bench-01/02/03，Playwright 1 秒内重建 86–87 帧，受 rAF 60fps 上限约束）。
   SVG 的 DOM 开销要到数千实体才成为瓶颈，而 DSL 硬上限是 12 实体/场景。
4. **回滚成本低**：`sample(t)` 与渲染完全解耦，换后端只需替换 `svg.mjs` +
   打包器，`program` / `skeleton` 载荷不变。

## 后果

- 正面：
  - 单文件 HTML **零外链、离线可播**（`render-verify` 有硬检查：
    禁止 `<script src>` / `<link>` / `@import` / `url(http…)` / `fetch(` / `XMLHttpRequest`）。
  - 任意 `t` 直接求值：`window.relanim.seek(t)`（浏览器）与 `renderFrameSVG(p, t)`（Node）。
  - 逐帧驱动：`requestAnimationFrame`，`play()` / `pause()` / `seek()` 三件套。
- 负面 / 需要接受的代价：
  - **每帧整棵 `<svg>` 重建**（`replaceChildren`）。30 实体 0.19ms 无感，但实体数上千时
    必须改成"只更新变化的属性"，那时要么新开 ADR，要么落 Canvas 降级。
  - 文本**不换行**：与布局层的单行度量（`textWidth`）保持一致，故意不做换行，
    否则布局层的盒与渲染层的字会不一致。
  - Canvas 降级**本次未实现**（roadmap 阶段 3 的可选项）。理由：SVG 已满足全部验收，
    在没有"实体数上千"的真实需求前写第二后端只会增加维护面。
    它作为"何时需要"的判据写在本条与 `私有交接记录`。
- 后续需要做的事：
  - 阶段 4 的"断言验证"通道可直接在 DOM 上做（`g.ent[data-id]` 的 bbox 与关系矩阵对照）。
  - 若引入主题切换，只需换 `theme` 载荷重新编译。

## 回滚

保留 `program`（时间轴编译产物）与 `skeleton`（静止几何）这两份**冻结数据**，
把 `packages/render/src/svg.mjs` 换成 Canvas/WebGL 实现即可，成本约 1 个会话。
"Node 抽帧 ≡ 浏览器抽帧"这条闸门会随后端更换而失效（这是本决策的**代价**，
不是缺陷），需在换后端时同步替换验证方式。

## 验证（证据落点）

`node scripts/render-verify.mjs` → `RENDER OK 3/3`：

| 检查 | 内容 |
|:---|:---|
| 自包含 | 3 个 bench 的 HTML 无任何外部引用 |
| Node 抽帧纯函数 | 同 `t` 两次 `renderFrameSVG` 字节相同 |
| 真的能渲染 | Playwright 加载 `file://`，逐 `t` seek + 截图到 `var/frames/`；用 canvas 光栅化自证"非背景像素 > 0"（t=0 全实体未入场时允许为 0） |
| Node ≡ 浏览器 | 归一化后 SVG 串逐字节一致 |
| 浏览器帧级可寻址 | 乱序 `seek` 与顺序 `seek` 的 SVG 哈希一一对应 |
| 性能 | 播放 1s 的重建帧数与平均耗时 |
