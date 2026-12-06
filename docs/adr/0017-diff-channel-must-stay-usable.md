# ADR-0017: D 通道（差异协议）超预算时**不得退化为叙述**

- 状态：**accepted**
- 日期：2026-10-17
- 会话：`ui-01`
- 模型：`deepseek/deepseek-v4-pro`
- 来源：`ui-01` 端到端验收 `ranim-05` 时发现（`ranim-05` 曾报告"D 通道 30 tok 对中文偏紧"，
  实测后发现**远不止偏紧**）
- 相关：ADR-0014（五通道协议）、ADR-0015（差异协议与等价性）、`docs/design.md` §5.3

## 背景

`ADDR-0014` 给 D 通道定了 **正常 30 tok / 异常 50 tok** 的预算，超限时走"自动摘要"。
这条规则对**给人/模型读的叙述型通道**是对的 —— 太长就摘要。

**但 D 通道的输出不是叙述，是要被程序消费的结构化数据（RFC 6902 补丁）。**

实测阈值（`skill` 场景，改中文文本）：

| 编辑量 | D 通道实际输出 | 可用？ |
|:---|:---|:---|
| 改 1 处 | `[{"op":"replace","path":"/entities/0/content/text","value":"…"}]` | ✅ 可 `relanim patch` 应用 |
| 改 **2** 处 | `补丁过大(42tok): 2 ops: replace /entities/0/content/text, replace …` | ❌ **不是合法 JSON** |
| 改 3 处 | `补丁过大(63tok): 3 ops: …` | ❌ |

**改两处文本就断。**

更糟的是：`SKILL.md` 第 6 步**明确教模型**走这条路：

> `relanim verify <dir> --prev <旧scene.json>` 只回 **JSON Patch**；
> 用 `relanim patch <dir> --patch p.json` 落盘

**文档教的流程会静默断掉**，且模型无从判断"这次该用 verify --prev 还是 diff"。

## 决定

**D 通道的输出永远是可用的补丁 —— 绝不退化为叙述。**

```
if 补丁 token ≤ 预算(30)：
    内联输出补丁                      # 小改动，省一次文件往返
else：
    把补丁写入文件，输出一行指针：
    D: 4 ops → <dir>/patch.json      # 约 8 tok，恒定
```

配套：

1. `verify --prev` 增加 **`--patch-out <path>`**，缺省写到 `<dir>/patch.json`
2. **`D:` 行永远以可机器解析的形式开头**（补丁本体或指针），不含叙述
3. `SKILL.md` 第 6 步补一句：**指针形式时读该文件**，两种形式都要能处理
4. 该改动**不违反** ADR-0014 的预算精神 —— 预算约束的是**进上下文的 token**，
   而指针形式恒约 8 tok，**比原来更省**（原来超限时输出 42–136 tok 的叙述）

## 理由

**摘要的前提是"输出给人读"。** D 通道不是 —— 它是本轮迭代**唯一**的机器接口。
把它摘要掉，等于把接口换成了散文：

- 模型无法应用 → 只能重写全量 DSL → **正是差异协议要避免的那件事**
- 而且比不做差异协议**更糟**：它先让模型以为有补丁，再给它一段解析不了的文本

**「沉默即正确」的推论是「说到就要能办」** —— 一个通道要么不说话，要么说能被消费的话。

## 后果

- 正面：迭代流程不再有"改到第二处就断"的悬崖；预算内的 token 更少
- 负面：多一个文件产物（`<dir>/patch.json`，应进 `.gitignore` 或由调用方清理）
- **待办**：
  - `packages/feedback`：D 通道改写为「内联 or 指针」
  - `packages/cli` 与 `skill/scripts/relanim.mjs`：接 `--patch-out`
  - `SKILL.md` 第 6 步、`skill/references/feedback.md` 的 `D` 行说明同步
  - `npm run check` 的 diff 闸门需覆盖「超预算 → 指针形式仍可用」

## 回滚

纯输出形式变更，消费方（`relanim patch`）语义不变。回滚即恢复内联+摘要。
