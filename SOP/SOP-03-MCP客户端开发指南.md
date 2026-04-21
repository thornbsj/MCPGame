# SOP-03: MCP客户端开发指南

> 本文档面向AI开发者，详细说明MCP_Client的Agent编排机制、Prompt构建流程、NPC对话系统，以及如何修改和扩展AI交互逻辑。

---

## 1. MCP_Client总体架构

MCP_Client是AI对话的编排中心，负责：
- 管理多个AI Agent（主模型、小模型）
- 构建各Agent的Prompt
- 连接MCP_Server的不同端点
- 处理NPC自主决策逻辑
- 文生图调用

入口文件：`MCP_Client/src/index.ts`
核心逻辑：`MCP_Client/src/Dialogue.ts`

核心依赖：
- `@openai/agents` — Agent运行时SDK（Agent, run, MCPServerStreamableHttp）
- `openai` — OpenAI兼容API客户端

---

## 2. Dialogue类核心方法

### 2.1 构造函数

```typescript
constructor(settings: SharedState)
```

初始化时创建：
- 2个OpenAI客户端：`openai`（主模型）、`openai_mini`（小模型）
- 4个MCP Server连接：`mcpServer_Main`(/mcp)、`mcpServer_World`(/WorldMCP)、`mcpServer_NPC`(/NPCMCP)、`mcpServer_tiny`(/TinyMCP)
- 设置全局默认OpenAI客户端和API类型

### 2.2 三种交互模式

#### 指令模式 — `Command_dialogue(ipt, initialize_Prompt)`

这是核心交互流程，执行完整的多Agent流水线：

```
① 清空dice_info → ② 获取当前世界状态
→ ③ chat_to_AI(ipt, "World") [World Agent]
→ ④ 检测世界是否变化
→ ⑤ chat_to_AI(ipt, "player") [Player Agent]
→ ⑥ convert_broadcast_to_NPCs() [转述Agent]
→ ⑦ 检查是否结局 → NPCs_respond() 或 生成结局
→ ⑧ 检查是否穿越世界 → refresh_enemy() + summary_world()
```

#### 喊话模式 — `public_talk(ipt)`

玩家对全部NPC广播发言：
1. 获取所有NPC和队友名称
2. 并行执行 `Talk_To_NPC(npc, ipt, "public")` 对每个NPC
3. NPC之间互相广播回应（`NPCs_broadcast`）
4. 每个NPC决定是否回应（`decide_to_talk`）

#### 私聊模式 — `private_talk(npc, ipt)`

与单个NPC深度对话：
1. 调用 `Talk_To_NPC(npc, ipt, "private")`
2. 不经过广播流程

---

## 3. Agent创建与运行

### 3.1 Agent创建模式

系统中没有持久化的Agent实例。每次交互都动态创建Agent：

```typescript
this.agent = new Agent({
  name: 'Agent',
  instructions: '你不再是一个LLM Assistant，而是一个智能的文字冒险游戏系统，现在请你智能地调用MCP中的函数。',
  mcpServers: mcpServers,  // 连接的MCP服务器
  model: this.settings.modelName
});
```

**关键**：`instructions`字段非常简短，实际的详细指令通过消息历史中的`system`角色消息传入。

### 3.2 MCP连接管理

MCP连接采用"按需创建，用完即关"模式：

```typescript
// 连接MCP Server
let attempt = 0;
let with_mcp = false;
while (attempt <= 3) {
  try {
    await mcpServer.connect();
    with_mcp = true;
    break;
  } catch (error) { attempt++; }
}

// 使用完毕后关闭
if (with_mcp) { await mcpServer.close(); }
```

### 3.3 LLM调用 — `get_LLM_result(agent, his)`

支持流式和非流式两种模式：

```typescript
// 流式模式
const result = await run(agent, his, { stream: true });
const stream = result.toTextStream({ compatibleWithNodeStreams: true });
// 通过事件监听收集完整文本

// 非流式模式
const result = await run(agent, his);
return result.finalOutput ?? "";
```

内置3次重试机制。

---

## 4. Prompt构建详解

### 4.1 构建入口 — `buildPrompt(ipt, type, initialize_Prompt, action, result)`

根据type分发：
- `"player"` → `build_Prompt_for_player()`
- `"World"` → `build_Prompt_for_world()`
- `"End"` → 直接从服务端获取ending_prompt
- `"NPC"` → 通过 `get_history()` 构建

返回的消息数组会经过 `getLastNHistory()` 截断，保留最近N条（N由window配置决定）。

### 4.2 Player Agent Prompt — `build_Prompt_for_player()`

构建逻辑：

```
1. 基础系统提示词 (configs.ts: systemPrompt)
2. 任务信息 (主线 + 支线)
3. NPC名称列表
4. 队友名称列表
5. 玩家队伍平均属性 (level, CON, DEX, INT, gold)
6. 技能信息 (玩家 + 队友)
7. 世界观信息 (baseLayer + dynamicLayer)
8. 重要历史信息 (summaryLogs)
9. 初始化提示词 (如果initialize=true)
10. 过场提示词 (如果有transition)
11. 特殊能力提示词 (如果hasSpecial=true)
12. Player Agent指令 (player_from_world_prompt)
13. EGO滤镜 (根据EGO值选择高/中/低自我值叙事风格)
```

### 4.3 World Agent Prompt — `build_Prompt_for_world()`

构建逻辑：

```
1. 基础系统提示词 (configs.ts: world_prompt)
2. 重要历史信息 (summaryLogs)
3. 世界观信息 (baseLayer)
4. 任务信息
5. 潜在NPC信息
6. 已有NPC和队友信息
7. 玩家队伍平均属性
8. 技能信息
9. 特殊能力提示词 (special_prompt_world)
10. 初始化提示词 (如果initialize=true)
11. 世界输出格式要求 (world_output_prompt)
```

### 4.4 NPC对话Prompt — `get_history(npc, mode, ipt, is_decide_to_talk)`

NPC的Prompt构建最复杂，有两种模式：

#### 决策模式（is_decide_to_talk=true）
```
1. 角色信息 (character_design)
2. 重要记忆 (previous_prompt)
3. 如有输入：DECIDE_TO_TALK_dialogue_prompt (公聊决策)
   如无输入：DECIDE_TO_TALK_prompt (反应决策) + 当前事件(current_prompt)
```

#### 对话模式（is_decide_to_talk=false）
```
1. 角色信息 (character_design)
2. 重要记忆 (previous_prompt)
3. 当前情境 (current_prompt)
4. 对话历史 (_conversationHistory)
   - 转换为user/assistant消息格式
   - 标记上下文前缀 (【公聊】/【私聊】)
5. 用户输入 (ipt)
6. MCP工具说明 (add_character_design / Betrayal / add_to_potential_member / summary_to_Player)
7. 预设对话示例 (preset_dialogue，仅在回应次数≤5时提供)
8. 对话规则 (mode对应的规则)
```

---

## 5. NPC自主决策系统

### 5.1 决策流程

```
NPC收到事件/发言
    │
    ▼
decide_to_talk() [连接 /NPCMCP_memory]
    │ AI判断: 输出 "回应" / "知晓" / ""
    │
    ├─ "回应" → Talk_To_NPC() [连接 /NPCMCP]
    │           → 生成NPC对话内容
    │           → 可能调用 add_character_design / Betrayal / ...
    │
    ├─ "知晓" → add_NPC_last_info()
    │           → 将current_prompt加入对话历史
    │           → 不输出文本
    │
    └─ "" → 忽略，不做任何处理
```

### 5.2 NPC对话历史管理

```typescript
// NPC的对话历史结构
interface ConversationMessage {
  speaker: string;       // 发言者
  message: string;       // 内容
  context: 'public' | 'private' | 'action';  // 上下文类型
  isRespond: boolean;    // 是否是NPC自己的回应
  timestamp: number;     // 时间戳
}
```

添加对话历史的API调用：
```
POST /game/addPrompt  { name, speaker, message, mode }
```

`mode` 对应 `context`：
- `"public"` → 公聊消息
- `"private"` → 私聊消息
- `"action"` → 动作/事件描述

### 5.3 NPC广播机制

在公聊模式下，所有NPC的回应会互相广播：

```typescript
// NPCs_broadcast(npc, npcs, results)
// 对每个NPC：
//   1. 将其他NPC的回应加入自己的对话历史
//   2. 将自己的回应也加入对话历史
//   3. 将回应显示到前端 (display_history)
```

### 5.4 should_public_response 控制

每个NPC有 `should_public_response` 属性，控制NPC在"回应"决策后是否实际生成对话。可通过API切换：
```
POST /game/change_public_response_status  { name }
```

---

## 6. EGO（自我值）滤镜系统

Player Agent的叙事风格根据玩家EGO值动态调整：

| EGO范围 | 滤镜 | 叙事风格 |
|---------|------|----------|
| ≥ 70 | `Prompt_with_Ego` | 文学性沉浸叙事，大量感官细节、隐喻、意识流 |
| 30-69 | `Prompt_with_Less_Ego` | 疏离感观察者叙事，理性分析介入，情感钝化 |
| < 30 | `Prompt_without_Ego` | 纯客观数据报告，零人称，系统日志风格 |

阈值定义在 `configs.ts`：
- `Ego_threshold_LESS = 70` — 高自我值阈值
- `Ego_threshold_danger = 30` — 危险低自我值阈值

---

## 7. 小模型专用功能

小模型（mini_model）负责参数量较小的任务：

### 7.1 敌人刷新 — `refresh_enemy()`

```
1. 构建世界观+任务+队伍状态Prompt
2. 连接 /TinyMCP
3. AI调用 refresh_enemys 函数生成三层级敌人
4. 文生图为敌人生成头像（如果启用）
```

### 7.2 世界总结 — `summary_world()`

```
1. 获取上个世界的世界观
2. 使用 compress_prompt 让AI总结
3. 通过 /game/addSummary API写入服务端
```

### 7.3 文生图提示词生成

```
1. 场景图: get_prompt_for_img() — 使用 DECIDE_TO_img_prompt
2. NPC头像: get_profile_img_prompt() — 使用 Img_prompt_for_profile
3. 敌人头像: profile_enemy() — 使用 Img_prompt_for_enemy
```

---

## 8. 文生图系统

### 8.1 调用链

```
AI生成提示词 → textToImage(settings, prompt, 500, 500) → 返回base64图片
```

文生图API：通义万相（DashScope），实现在 `Text2Img.ts`。

### 8.2 头像回退机制

如果文生图失败或未启用，使用预置的像素头像（`img_profiles.ts`中的28个base64图片）：
```typescript
const profile_idx = Math.floor(Math.random() * 28);
return img_dict.img_base64.get(`img_${profile_idx}_left`);
```

### 8.3 文生图调用时机

| 场景 | 触发函数 | 使用模型 |
|------|----------|----------|
| NPC新增 | `set_NPC_profile()` | 小模型生成提示词 → 文生图 |
| 敌人刷新 | `profile_enemy()` | 小模型生成提示词 → 文生图 |
| 指令模式后 | `get_prompt_for_img()` | 小模型判断是否需要 → 文生图 |
| 玩家头像 | `set_player_profile()` | 直接用输入或随机 |

**注意**：文生图有rate limit，不能使用Promise.all并行调用。NPC头像是串行处理的。

---

## 9. SharedState配置详解

```typescript
class SharedState {
  // AI模型配置
  baseurl: string          // 主模型API地址
  apikey: string           // 主模型API密钥
  modelName: string        // 主模型名称
  temperature: number      // 温度 (默认0.5)
  stream: boolean          // 是否流式 (默认false)

  // 小模型配置
  mini_model_baseurl: string
  mini_model_apikey: string
  mini_model: string
  mini_model_temperature: number
  mini_model_stream: boolean

  // 文生图配置
  img_generation: boolean       // 是否启用
  img_generation_baseurl: string
  img_generation_apikey: string
  img_generation_model: string

  // 服务器连接
  MCP_Server: string       // MCP_Server地址
  port: number             // MCP_Server端口 (默认3000)

  // 对话历史
  history: Message[]           // Player Agent对话历史
  world_history: Message[]     // World Agent对话历史
  display_history: string[]    // 前端显示历史

  // 窗口大小（控制发给AI的消息条数）
  window_for_WorldView: number     // 默认7
  window_for_command: number       // 默认7
  window_for_NPC: number           // 默认7
  window_for_NPC_Dialogue: number  // 默认7
}
```

---

## 10. 修改与扩展指南

### 10.1 新增交互模式

1. 在 `index.ts` 中添加新的Express路由
2. 在 `Dialogue.ts` 中实现对应的对话逻辑
3. 参照 `Command_dialogue()` 的模式构建Agent和Prompt

### 10.2 修改Agent行为

1. **修改系统提示词**：编辑 `configs.ts` 中对应的prompt字段
2. **修改MCP工具选择**：调整Agent连接的MCP端点（`mcpServers`参数）
3. **修改输出格式**：修改 `world_output_prompt` 和 `player_from_world_prompt`

### 10.3 新增NPC决策逻辑

1. 在 `NPCs.ts` 中添加新的NPC状态字段
2. 在 `NPCMCP` 或 `NPCMCP_memory` 端点注册新工具
3. 在 `configs.ts` 中编写工具提示词
4. 在 `Dialogue.ts` 的 `get_history()` 中添加新的决策prompt

### 10.4 调整对话窗口大小

修改 `SharedState` 中的 `window_for_*` 参数。值越大，发给AI的上下文越多，但token消耗也越大。

---

## 11. try_to_fet工具函数

所有HTTP请求通过 `try_to_fet()` 发送，内置3次重试：

```typescript
async function try_to_fet(
  mode: "GET" | "POST",
  url: string,
  post_value: any,
  need_return: boolean = true
)
```

失败时：
- 3次重试
- 如果仍失败，返回 `undefined`
- POST请求失败时打印"以下信息未能给到游戏端"
