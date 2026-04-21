# SOP-02: MCP服务器开发指南

> 本文档面向AI开发者，详细说明MCP_Server的架构、MCP工具注册机制、REST API接口，以及如何新增/修改MCP工具和游戏逻辑。

---

## 1. MCP_Server总体架构

MCP_Server是一个Express.js应用，同时承担两个角色：
1. **HTTP REST服务器**：提供游戏状态查询/修改的API
2. **MCP服务器**：注册MCP工具函数，供AI Agent通过StreamableHTTP协议调用

入口文件：`MCP_Server/src/MCP_Server.ts`

核心依赖：
- `@modelcontextprotocol/sdk` — MCP协议SDK
- `zod` — 参数校验
- `express` + `body-parser` — HTTP服务

---

## 2. MCP工具注册机制

### 2.1 无状态模式

**关键设计**：每次MCP请求都创建全新的`McpServer`和`StreamableHTTPServerTransport`实例。

```typescript
expressApp.post('/mcp', async (req, res) => {
  const server = new McpServer({ name: "GM", version: "1.0.0" });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

  res.on('close', () => {
    transport.close();
    server.close();
  });

  // 注册工具...
  server.registerTool("tool_name", { ... }, async ({ params }) => { ... });

  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});
```

**原因**：无状态模式避免多客户端并发时的请求ID冲突。每个请求完全隔离。

**副作用**：
- GET和DELETE请求返回405（不支持SSE通知和会话终止）
- 工具描述（description）在每个请求中被重新读取，因此可以动态生成

### 2.2 工具注册三要素

```typescript
server.registerTool(
  "tool_name",                    // 1. 工具名称
  {
    title: "工具标题",             // 2. 工具元数据
    description: prompt_string,    //    ★ description是给AI看的提示词，至关重要
    inputSchema: { param: z.string() }  //    参数Schema（zod）
  },
  async ({ param }) => {          // 3. 工具实现函数
    // 游戏逻辑处理
    return { content: [{ type: "text", text: result_string }] };
  }
);
```

### 2.3 工具提示词的重要性

**`description`字段是AI决定是否调用、如何调用此工具的唯一依据。** 所有工具提示词定义在`defaultconfig.ts`中，格式统一为：

```
**函数名**: `tool_name`
**功能描述**: ...
**调用时机**: ✅ 应当调用的情况 / ❌ 不应当调用的情况
**参数说明**: | 参数 | 类型 | 要求 |
**关键约束**: ⚠️ 重要限制
```

### 2.4 现有工具一览

#### WorldMCP端点工具（World Agent使用）

| 工具名 | 功能 | 参数 |
|--------|------|------|
| `complete_main_quest` | 完成主线任务，推进阶段 | 无参数 |
| `add_world_info` | 更新世界动态事件 | `info: string` |
| `add_NPC` | 添加NPC到游戏中 | `name, CON, DEX, INT, level, skill, skill_desc, dependent, item, item_description` |
| `refresh_side_quest` | 更新支线任务文本 | `s: string` |
| `abilityCheck` | DnD式属性检定 | `baseDifficulty: string, usedSkill: boolean, relevantAbility: string` |
| `get_NPC_setting` | 获取NPC人设 | `npc_name: string` |

#### /mcp端点工具（Player Agent使用）

| 工具名 | 功能 | 参数 |
|--------|------|------|
| `battle` | 与NPC/队友战斗 | `npc_names: string[]` |
| `changeStatus` | 修改角色属性 | `npc: string, name: string, value: number` |
| `addSkill` | 添加技能 | `npc: string, name: string, description: string, dependent: string` |
| `gainItem` | 获得物品 | `npc: string, name: string, description: string` |
| `minusItem` | 失去物品 | `npc: string, name: string, description: string` |

#### NPCMCP端点工具（NPC Agent使用）

| 工具名 | 功能 | 参数 |
|--------|------|------|
| `add_character_design` | 更新NPC人设 | `name: string, new_info: string` |
| `Betrayal` | NPC叛变 | `name: string` |
| `add_to_potential_member` | 设为潜在队友 | `name: string` |
| `summary_to_Player` | NPC信息同步到主对话 | `name: string, summary: string` |

#### NPCMCP_memory端点工具

| 工具名 | 功能 | 参数 |
|--------|------|------|
| `update_system_memory` | 记录NPC长期记忆 | `name: string, memory_content: string, relevance_level: number` |

#### TinyMCP端点工具（小模型使用）

| 工具名 | 功能 | 参数 |
|--------|------|------|
| `refresh_enemys` | 生成三层级敌人 | `regular, regular_item_names, regular_item_description, regular_skill, elite, elite_item_names, elite_item_description, elite_skill, badass, badass_item_names, badass_item_description, badass_skill` |

---

## 3. REST API参考

### 3.1 游戏初始化与存档

| 方法 | 路径 | 功能 | 请求体 |
|------|------|------|--------|
| GET | `/initialize` | 重置游戏 | - |
| POST | `/initialize_name` | 设置玩家名字 | `{ name: string }` |
| GET | `/save_slots` | 获取6个存档槽信息 | - |
| POST | `/save` | 保存到指定槽位 | `{ slot: number }` |
| POST | `/load` | 从指定槽位读取 | `{ slot: number }` |
| POST | `/delete` | 删除指定存档 | `{ slot: number }` |

存档文件格式：`save{N}.sav`（JSON格式），N为1-6。

### 3.2 游戏状态查询

| 方法 | 路径 | 功能 | 返回 |
|------|------|------|------|
| GET | `/game/status` | 获取完整游戏状态 | Game.toJson() + 额外prompt字段 |

`/game/status` 返回的额外字段：
- `current_worldview` — 当前世界完整提示词
- `current_base_worldview` — 当前世界基础设定
- `enemy_prompt` — 敌人生成提示词
- `dynamic_prompt` — 最近动态事件
- `quest_prompt` — 当前主线任务提示词
- `NPC_prompt` — 当前可用NPC提示词
- `special_prompt_world` — 世界Agent特殊能力提示词
- `special_prompt_player` — 玩家Agent特殊能力提示词

### 3.3 游戏状态修改

| 方法 | 路径 | 功能 | 请求体 |
|------|------|------|--------|
| POST | `/game/chageSkill` | 绑定战斗技能 | `{ name, skill_name, skill_description, skill_dependent }` |
| POST | `/game/change_public_response_status` | 切换NPC公开回应 | `{ name }` |
| POST | `/game/addSkill` | 添加技能 | `{ name, skill_name, skill_description, skill_dependent }` |
| POST | `/game/addPrompt` | 为NPC添加对话消息 | `{ name, speaker, message, mode }` |
| GET | `/game/clean_dice_info` | 清空掷骰结果 | - |
| GET | `/game/get_dice_info` | 获取掷骰结果 | `{ dice_info, transition }` |
| POST | `/game/get_NPC` | 获取NPC详情 | `{ name }` |
| POST | `/game/add_NPC_last_info` | 将current_prompt加入NPC对话历史 | `{ name }` |
| GET | `/game/checkBetrayal` | 检查并执行叛变 | - |
| GET | `/game/BattleBtn` | 触发战斗（使用刷新的敌人） | - |
| POST | `/game/getProfile` | 获取角色头像 | `{ name }` |
| POST | `/game/setProfile` | 设置角色头像 | `{ name, profile }` |
| POST | `/game/setEnemyProfile` | 设置敌人头像 | `{ name, profile }` |
| POST | `/game/addSummary` | 添加世界观总结 | `{ summary }` |
| POST | `/add_to_party` | 将NPC加入队友 | `{ name }` |
| POST | `/broadcastPrompt` | 广播提示词给所有NPC | `{ prompt }` |

---

## 4. 新增MCP工具的步骤

### 步骤1: 编写工具提示词

在 `defaultconfig.ts` 的 `AppConfig` 接口中添加新字段：

```typescript
interface AppConfig {
  // ... 现有字段
  my_new_tool: string;  // 新增
}
```

在 `defaultConfig` 对象中编写提示词，遵循统一格式：

```typescript
my_new_tool: `**函数名**: \`my_new_tool\`
**功能描述**:
简要描述工具功能

**调用时机**:
✅ 应当调用的场景
❌ 不应当调用的场景

**参数说明**:
| 参数 | 类型 | 要求 |
|------|------|------|
| \`param1\` | 字符串 | 描述 |

**关键约束**:
⚠️ 重要限制条件`
```

### 步骤2: 在MCP_Server.ts中注册工具

在对应的MCP端点处理器中注册：

```typescript
server.registerTool(
  "my_new_tool",
  {
    title: "新工具",
    description: defaultConfig.my_new_tool,
    inputSchema: { param1: z.string() }
  },
  async ({ param1 }) => {
    const success_info = `成功: ${param1}`;
    const faild_info = `失败: ${param1}`;
    try {
      // 调用Game类方法
      game.myNewMethod(param1);
      return { content: [{ type: "text", text: success_info }] };
    } catch (error) {
      console.log(error);
      return { content: [{ type: "text", text: faild_info }] };
    }
  }
);
```

### 步骤3: 在GM.ts中实现游戏逻辑

```typescript
myNewMethod(param1: string): void {
  // 实现具体游戏逻辑
}
```

### 步骤4: 确保序列化兼容

在 `Game.toJson()` 和 `Game.load()` 中处理新增的数据字段。

---

## 5. 修改现有MCP工具的注意事项

1. **提示词修改**：只改 `defaultconfig.ts` 中的字符串即可，无需改动代码逻辑
2. **参数修改**：需同时修改 `inputSchema`（zod定义）和工具实现函数
3. **逻辑修改**：修改 `GM.ts` 中对应的方法
4. **新增端点**：需在 `MCP_Server.ts` 中添加新的 POST/GET/DELETE 路由处理器，参照现有端点的模板

### 已注释掉的工具

以下工具已被注释掉（功能保留但未启用）：
- `change_world` — 世界穿越（现为自动触发）
- `buildPrompt` — 构建NPC提示词（现为自动触发）
- `end` — 结局生成（现为自动触发）
- `text2Img` — 文生图（移至客户端处理）
- `decide_to_talk` — NPC是否开口（移至客户端Decision逻辑）

---

## 6. Game类的关键方法详解

### 6.1 世界观管理

```typescript
// 初始化世界（启动时调用，从defaultconfig读取）
add_world_info(world, baseLayer, stages, isFinal, transition, hasSpecial, enemy_prompt): void

// 添加动态事件
add_world_dynamic_info(world, data): void

// 推进主线任务
advanceToNextStage(): string  // 返回推进结果文本

// 获取当前世界可用NPC
getCurrentNPCs(): string
```

### 6.2 NPC管理

```typescript
// 添加NPC（从预设中查找人设）
add_NPC(name, CON, DEX, INT, level, character_design, preset_dialogue, skill?, ...): void

// 将NPC加入队友
add_partyMembers(NPC_name): void  // 从NPCs Map移到player.partyMembers
```

### 6.3 属性检定（DnD式掷骰）

```typescript
abilityCheck(baseDifficulty, usedSkill, relevantAbility): string
// baseDifficulty: "easy"|"mid"|"hard"|"extreme" → DC 8/12/16/20
// usedSkill: 是否使用相关技能（true=+2加值）
// relevantAbility: "CON"|"DEX"|"INT"
// 掷d20 + 属性加值 + 技能加值 vs 调整后DC
// 自然1=大失败，自然20=大成功
// 返回: "玩家的行为成功了" 等描述文本
```

### 6.4 战斗系统

```typescript
battle(npc_names?: string[]): string  // 返回JSON.stringify(BattleLog[])
// 1. npc_names非空：与指定NPC/队友战斗
// 2. npc_names为空：使用refresh_enemys生成的敌人
// 战后处理：掉落物、血量保底（25%最大HP）、经验分配、金钱获取
```

### 6.5 状态变更

```typescript
changeStatus(npc, name, value): void
// npc: "self"=玩家, 其他=NPC名
// name: "hp"|"mp"|"CON"|"DEX"|"INT"|"EGO"|"morality"|"exp"|"gold"
// value: 正数增加，负数减少
// 注意：hp和gold有Math.min(value, 1)的bug，应该是Math.max
```

### 6.6 buildPrompt机制

```typescript
buildPrompt(s: string, For_NPC_Respond: boolean = false): void
// 将信息追加到所有NPC和队友的current_prompt中
// 每次NPC参与对话前，current_prompt会被加入对话历史（add_last_situation）
// 之后current_prompt被清空
```

---

## 7. 已知问题与改进方向

1. **changeStatus中的Math.min bug**：`Character.ts:84` 中 `this.hp = Math.min(this.hp+value,1)`，**此处是为了避免在行动阶段就让hp归零导致玩家进入战斗后立刻死亡造成bug，故而不是bug。**
2. **add_NPC中的重名检查**：`GM.ts:332-340` 中 `current_npc` 变量逻辑有误，先检查partyMembers再检查NPCs，但两个检查块之间用了 `else` **暂时不考虑现存NPC和partyMembers重名，故而此处逻辑无误**
3. **build_enemy_team中的 `in` 操作符**：`GM.ts:607` 中 `if(k in npc_name)` 使用了数组的 `in` 操作符检查索引而非值，应该用 `npc_name.includes(k)`
4. **NPC查找不一致**：部分方法只查 `game.NPCs`，不查 `game.player.partyMembers`，导致对队友的操作可能失败
5. **存档路径**：存档文件使用相对路径（如 `save1.sav`），与工作目录绑定，可能不够健壮 **暂时不改这里的逻辑**