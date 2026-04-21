# SOP-05: Prompt工程与AI交互规范

> 本文档面向AI开发者，详细说明项目中所有Prompt的设计哲学、编写规范和调优方法。这是项目中最关键的知识领域——Prompt质量直接决定游戏体验。

---

## 1. Prompt体系架构

项目的Prompt分布在两个位置：

| 文件 | 用途 | 类型 |
|------|------|------|
| `MCP_Server/src/defaultconfig.ts` | MCP工具描述（给AI看的函数说明） | 工具Prompt |
| `MCP_Client/src/configs.ts` | Agent系统提示词（给AI看的角色指令） | Agent Prompt |

两者协同工作：
- **Agent Prompt** 告诉AI"你是谁、你的职责是什么、你应该如何输出"
- **工具Prompt** 告诉AI"你可以调用什么函数、什么时候调用、参数怎么填"

---

## 2. MCP工具提示词编写规范

### 2.1 统一格式

所有工具提示词必须遵循以下结构：

```markdown
**函数名**: `tool_name`
**功能描述**:
[1-2句话概述功能]

**调用时机**:
✅ [应当调用的场景，用列表]
❌ [不应当调用的场景，用列表]

**参数说明**:
| 参数 | 类型 | 要求 |
|------|------|------|
| `param1` | 类型 | 描述 |

**关键约束**:
⚠️ [重要限制条件]
```

### 2.2 编写原则

1. **正面引导 + 反面禁止**：同时告诉AI什么时候该用、什么时候不该用
2. **用✅❌⚠️符号**：视觉上区分正面、负面、警告信息
3. **提供示例**：正确和错误的示例对比
4. **参数约束明确**：类型、取值范围、格式要求
5. **禁止模糊表述**：避免"适当时候"、"酌情"等模糊词

### 2.3 现有问题与改进方向

**问题1：AI过度迎合玩家**

当前工具提示词中缺少对"AI不应一味顺从玩家"的强调。`abilityCheck` 函数的引入就是为了解决这个问题，但其他工具仍可能被AI过度使用来满足玩家需求。

**改进建议**：
- 在 `add_world_info` 中强调"只记录客观发生的重大变化，不记录玩家期望但未实际发生的事"
- 在 `changeStatus` 中加入"状态变化必须基于客观游戏逻辑，而非玩家的主观期望"

**问题2：工具调用遗漏**

World Agent有时忘记调用 `add_NPC`，导致场景中出现未注册的NPC。

**改进建议**：
- 已在 `world_output_prompt` 中加入"NPC创建规则"强调
- 可进一步在工具提示词中增加"宁可重复调用，绝不遗漏调用"的原则（已实现）

**问题3：信息权重不均**

所有信息在Prompt中等权呈现，AI可能忽视关键信息。

**改进建议**：
- 使用Markdown层级（`##`/`###`/`**粗体**`）区分信息重要性
- 将关键约束放在Prompt开头或结尾（首因/近因效应）

---

## 3. Agent提示词详解

### 3.1 World Agent提示词

**核心文件**: `configs.ts` → `world_prompt` + `world_output_prompt`

**角色定位**: "智能游戏系统，分析玩家行为对外界造成的影响或变化"

**输出格式** (world_output_prompt):
```
### **世界动态：**
[客观第三人称描述世界中发生的变化]

### **行动总结（可选）：**
- 调用 `add_world_info` → "世界信息更新了：[具体描述]"
- 调用 `add_NPC` → "添加新的NPC：[NPC名字]"
- ...
```

**关键设计决策**：
- World Agent输出客观事实，不包含玩家主观体验
- 输出分为"世界动态"和"行动总结"两部分
- "行动总结"将MCP函数调用转化为自然语言，作为Player Agent的输入依据

### 3.2 Player Agent提示词

**核心文件**: `configs.ts` → `systemPrompt` + `player_from_world_prompt`

**角色定位**: "玩家角色的感知滤镜"

**核心逻辑**：
1. 接收World Agent的输出
2. 将客观世界变化转化为第一人称沉浸式叙述
3. 根据EGO值调整叙事风格
4. 同时拥有MCP工具（battle/changeStatus/addSkill/gainItem/minusItem）

**EGO滤镜**（3档叙事风格）：

| EGO值 | 风格 | 关键特征 |
|-------|------|----------|
| ≥70 | 文学性沉浸叙事 | 感官细节、隐喻、意识流、情感丰富 |
| 30-69 | 疏离感观察者 | 理性分析、情感钝化、中性描述 |
| <30 | 纯客观数据报告 | 系统日志、零人称、功能化词汇 |

**设计要点**：
- 三档风格有明确的"禁止描述"和"允许描述"列表
- 每档都有示例对比（错误 vs 正确）
- 禁止AI描述玩家的决策/意图/行动计划，保留玩家的决策权

### 3.3 转述Agent提示词

**核心文件**: `configs.ts` → `player_movement_to_npc_prompt`

**角色定位**: 将玩家第一人称叙述转为第三人称客观事件广播

**转换规则**：
- 移除内心独白、情感描述、主观滤镜
- 只保留NPC可观察到的外部行为
- 使用事件标签格式：`[玩家行动]` `[尝试结果]` `[状态变化]` `[对话发言]` `[环境变化]` `[世界事件]` `[穿越世界]`

**示例**：
| 玩家输入（第一人称） | NPC接收格式 |
|---|---|
| "我心跳加速，小心翼翼地打开宝箱，天啊！是一把闪闪发光的魔法剑！" | `[玩家行动] 玩家打开宝箱 → 宝箱内出现一把魔法剑。`<br>`[环境变化] 魔法剑发出微弱的蓝色光芒。` |

### 3.4 NPC决策提示词

**核心文件**: `configs.ts` → `DECIDE_TO_TALK_prompt` / `DECIDE_TO_TALK_dialogue_prompt`

**决策流程**：
```
第一阶段：信息感知检查
  → 我是否在物理/信息上能察觉到此事件？
  → 场景隔离原则

第二阶段：MCP函数调用决策
  → 是否需要 update_system_memory？
  → 基于长期记忆调用标准判断

第三阶段：回应/知晓决策
  → 行为重要性评估
  → 角色性格权重
  → 输出 "回应" / "知晓" / ""
```

**输出严格约束**：
- 只能输出三个值之一：`"回应"`、`"知晓"`、`""`（空文本）
- 不允许任何其他内容（无引号、无空格、无标点）

### 3.5 小模型专用提示词

**文生图判断** — `DECIDE_TO_img_prompt`：
- 判断当前场景是否值得生成图像
- 必须调用的场景：初始化、完成主线、穿越世界、结局
- 禁止场景：常规战斗、对话、探索

**世界总结** — `compress_prompt`：
- 提取世界核心要素和当前状态
- 固定结构：世界标识 → 基础设定要点 → 当前状态摘要 → 动态事件关键点
- 300字以内

**敌人刷新** — `prompt_for_refresh_enemy`：
- 强制调用 `refresh_enemys` 函数
- 优先级：特殊任务要求 > 紧急上下文威胁 > 预设敌人列表

---

## 4. 初始化Prompt

### 4.1 World Agent初始化

`initialize_Prompt` (configs.ts)：
```
# 世界观初始化导演
## 核心职责：一次性初始化游戏世界
## 初始化任务：
- 识别关键NPC（必须调用add_NPC创建罗兰）
- 确定核心任务框架
- 明确特殊状态需求
```

### 4.2 Player Agent初始化

`initialize_prompt_player` (configs.ts)：
```
# 第一人称叙事导演
## 核心职责：将初始化成果转化为沉浸式开场体验
## 关键提示：
- 用"回忆"介绍世界观
- 影魔是首次突发事件
- 本轮对话不要调用MCP中的任何函数
```

**设计意图**：初始化时Player Agent不调用任何MCP函数，因为World Agent已经处理了所有初始化操作。

---

## 5. 对话历史管理

### 5.1 窗口机制

对话历史通过 `getLastNHistory(messages, n)` 截断，保留最近N条消息：

| Agent | 窗口配置 | 默认值 |
|-------|----------|--------|
| World Agent | `window_for_WorldView` | 7 |
| Player Agent | `window_for_command` | 7 |
| NPC Agent (决策) | `window_for_NPC` | 7 |
| NPC Agent (对话) | `window_for_NPC_Dialogue` | 7 |

### 5.2 NPC记忆体系

NPC有三层记忆：

| 层级 | 字段 | 特点 | 持久性 |
|------|------|------|--------|
| 短期记忆 | `_conversationHistory` | 完整对话历史，受窗口限制 | 会话内 |
| 中期记忆 | `current_prompt` | 当前轮次的事件信息 | 单轮 |
| 长期记忆 | `previous_prompt` | 通过`update_system_memory`写入 | 永久 |

**长期记忆格式**：
```
【5星】玩家曾救过我一命，我欠他一份人情。
【3星】玩家告诉我城东有密道可以出城。
【1星】玩家喜欢收集蓝色水晶。
```

### 5.3 世界记忆

| 层级 | 字段 | 用途 |
|------|------|------|
| 基础设定 | `WorldView.baseLayer` | 世界固有设定，不可变 |
| 动态事件 | `WorldView.dynamicLayer` | 通过`add_world_info`追加 |
| 世界总结 | `Game.summaryLogs` | 穿越世界后的压缩总结 |
| NPC同步 | `Game.summaryLog_NPC` | NPC的关键信息同步 |

---

## 6. Prompt调优方法论

### 6.1 常见问题与对应Prompt调整

| 问题 | 根因 | 调整方向 |
|------|------|----------|
| AI过度迎合玩家 | 工具调用缺乏约束 | 加强❌禁止场景描述，引入`abilityCheck`增加不确定性 |
| AI忘记调用add_NPC | 工具提示词不够醒目 | 在Agent Prompt中加入NPC创建规则强调 |
| NPC对话千篇一律 | NPC人设不够具体 | 丰富`presets`和`preset_dialogue`，添加"回应偏好" |
| 世界观信息被忽视 | 信息权重不均 | 使用Markdown层级强调重要信息 |
| 战斗触发不当 | `battle`工具调用条件模糊 | 明确"主动发起"和"现存NPC"的约束 |
| 玩家属性变化随意 | `changeStatus`调用过频 | 加强"必须基于客观游戏逻辑"的约束 |
| NPC记忆丢失 | 对话窗口过小 | 增大`window_for_NPC_Dialogue`，或引导更多`update_system_memory`调用 |
| 转场体验断裂 | Player Agent未正确处理transition | 激活`player_world_transition_prompt`强制处理 |

### 6.2 修改Prompt的测试流程

1. 修改 `defaultconfig.ts` 或 `configs.ts` 中的提示词
2. 重启MCP_Server和MCP_Client
3. 初始化新游戏，测试以下场景：
   - 指令模式：基本指令 → 世界变化 → 主线完成 → 世界穿越
   - 喊话模式：NPC是否合理回应
   - 私聊模式：NPC是否保持人设
   - 战斗：技能克制是否生效
   - 结局：不同morality/EGO组合是否正确触发

### 6.3 Prompt编写检查清单

- [ ] 是否同时提供了✅和❌的使用场景？
- [ ] 参数约束是否明确（类型、取值范围、格式）？
- [ ] 是否提供了正确/错误的示例对比？
- [ ] 关键约束是否用⚠️标记？
- [ ] 描述是否避免了模糊表述（如"适当时候"）？
- [ ] 是否与代码逻辑一致（Prompt描述的行为在代码中有实现）？
- [ ] 是否考虑了边界情况（如NPC名重复、属性为0等）？

---

## 7. 关键Prompt索引

| Prompt名称 | 所在文件 | 用途 |
|------------|----------|------|
| `systemPrompt` | configs.ts | Player Agent基础指令 |
| `world_prompt` | configs.ts | World Agent基础指令 |
| `world_output_prompt` | configs.ts | World Agent输出格式 |
| `player_from_world_prompt` | configs.ts | Player Agent转换指令 |
| `player_movement_to_npc_prompt` | configs.ts | 转述Agent指令 |
| `player_world_transition_prompt` | configs.ts | 世界穿越处理指令 |
| `initialize_Prompt` | configs.ts | World Agent初始化指令 |
| `initialize_prompt_player` | configs.ts | Player Agent初始化指令 |
| `Prompt_with_Ego` | configs.ts | 高EGO叙事风格 |
| `Prompt_with_Less_Ego` | configs.ts | 中EGO叙事风格 |
| `Prompt_without_Ego` | configs.ts | 低EGO叙事风格 |
| `DECIDE_TO_TALK_prompt` | configs.ts | NPC决策指令（指令模式） |
| `DECIDE_TO_TALK_dialogue_prompt` | configs.ts | NPC决策指令（喊话模式） |
| `DECIDE_TO_img_prompt` | configs.ts | 文生图判断指令 |
| `compress_prompt` | configs.ts | 世界总结指令 |
| `prompt_for_refresh_enemy` | configs.ts | 敌人刷新指令 |
| `Img_prompt_for_profile` | configs.ts | NPC头像提示词生成 |
| `Img_prompt_for_enemy` | configs.ts | 敌人头像提示词生成 |
| `special_prompt` | defaultconfig.ts | 世界Agent特殊能力 |
| `special_prompt_player` | defaultconfig.ts | 玩家Agent特殊能力 |
| 所有MCP工具description | defaultconfig.ts | 工具调用提示词 |

---

## 8. 前端展示与Markdown

AI输出内容支持Markdown渲染（如粗体、列表、引用等），实现位于：
- `MCPGame/src/renderer/src/render_markdown.ts`

这意味着Prompt中可以引导AI使用Markdown格式来增强输出可读性。当前Player Agent的输出已经是Markdown格式。
