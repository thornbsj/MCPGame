# SOP-01: 项目架构与概览

> 本文档面向AI开发者，提供MCPGame项目的全局架构视图，帮助快速理解各模块的职责与交互关系。

---

## 1. 项目概述

MCPGame是一个基于MCP（Model Context Protocol）架构的AI驱动角色扮演游戏。玩家通过文字指令与AI交互，AI通过调用MCP工具函数修改游戏状态，实现动态世界观构建、NPC自主行为和丰富的剧情互动。

核心技术栈：
- **语言**: TypeScript
- **后端**: Node.js + Express.js
- **前端**: Electron + Vue.js
- **AI SDK**: @openai/agents（Agent + MCP协议）
- **MCP传输**: StreamableHTTP（无状态模式）

---

## 2. 三层架构

```
┌─────────────────────────────────────────────────────────────┐
│                    MCPGame (Electron)                        │
│  用户界面：游戏画面、对话显示、战斗动画、背包、设置          │
│  端口: 由Electron配置决定 (默认3001)                         │
└──────────────────────────┬──────────────────────────────────┘
                           │ HTTP REST API
                           ▼
┌─────────────────────────────────────────────────────────────┐
│                    MCP_Client (AI客户端)                      │
│  AI对话编排：多Agent流水线、Prompt构建、MCP调用             │
│  端口: 由config.json配置 (默认3002)                         │
└──────────────────────────┬──────────────────────────────────┘
                           │ HTTP REST API + MCP (StreamableHTTP)
                           ▼
┌─────────────────────────────────────────────────────────────┐
│                    MCP_Server (游戏服务器)                    │
│  游戏逻辑：Game状态机、MCP工具注册、存档系统                │
│  端口: 由config.json配置 (默认3000)                         │
└─────────────────────────────────────────────────────────────┘
```

### 2.1 MCP_Server（游戏核心逻辑服务器）

**路径**: `MCP_Server/src/`

**职责**:
- 维护全局唯一 `Game` 实例（GM.ts），管理所有游戏状态
- 注册MCP工具函数，供AI Agent调用
- 提供REST API供前端查询/修改游戏状态
- 处理存档/读档

**核心文件**:
| 文件 | 职责 |
|------|------|
| `MCP_Server.ts` | Express入口，注册路由和MCP端点 |
| `GM.ts` | `Game`类：游戏核心状态机 |
| `Worldview.ts` | `WorldView`类：世界观与阶段管理 |
| `NPCs.ts` | `NPC`类：NPC状态与对话历史 |
| `Player.ts` | `Player`类：玩家角色 |
| `Character.ts` | `Character`基类：通用属性与方法 |
| `Battle.ts` | `Battle`类：回合制战斗系统 |
| `Skill.ts` | `Skill`类：技能定义 |
| `enemy.ts` | `potential_enemy`/`enemy`类：敌人 |
| `defaultconfig.ts` | MCP工具描述提示词 + 游戏配置 |
| `default_NPC_config.ts` | 15个NPC预设配置 |
| `default_world_configs.ts` | 4个世界配置 |
| `configLoader.ts` | 从config.json加载服务器配置 |

**MCP端点**（均在MCP_Server.ts中注册）:
| 端点 | 用途 | 可用工具 |
|------|------|----------|
| `POST /mcp` | 主Agent（Player Agent） | battle, changeStatus, addSkill, gainItem, minusItem |
| `POST /WorldMCP` | 世界观Agent（World Agent） | complete_main_quest, add_world_info, add_NPC, refresh_side_quest, abilityCheck, get_NPC_setting |
| `POST /NPCMCP` | NPC Agent | add_character_design, Betrayal, add_to_potential_member, summary_to_Player |
| `POST /NPCMCP_memory` | NPC记忆更新 | update_system_memory |
| `POST /TinyMCP` | 小模型Agent | refresh_enemys |

**重要**: MCP端点采用**无状态模式**——每次请求都创建新的`McpServer`和`StreamableHTTPServerTransport`实例，请求结束后关闭。`sessionIdGenerator`设为`undefined`，不支持SSE通知和DELETE会话终止。

### 2.2 MCP_Client（AI对话客户端）

**路径**: `MCP_Client/src/`

**职责**:
- 编排多Agent对话流水线（World Agent → Player Agent → NPC Agent）
- 构建各Agent的Prompt
- 管理AI模型连接（主模型 + 小模型）
- 处理NPC自主决策（是否知晓/回应/记录记忆）
- 文生图（NPC头像、敌人头像、场景图）

**核心文件**:
| 文件 | 职责 |
|------|------|
| `index.ts` | Express入口，定义API路由，自动启动Electron |
| `Dialogue.ts` | `Dialogue`类：AI对话核心编排 |
| `Message.ts` | `Message`类：对话消息 |
| `configs.ts` | 客户端Prompt配置（Agent系统提示词） |
| `settings.ts` | `SharedState`类：全局共享状态 |
| `Text2Img.ts` | 通义万相API文生图调用 |
| `img_profiles.ts` | 预置base64像素头像 |

### 2.3 MCPGame（Electron前端）

**路径**: `MCPGame/src/`

**职责**:
- 渲染游戏UI（Vue组件）
- 展示对话、战斗动画、角色信息
- 提供设置界面、存档管理
- 通过HTTP与MCP_Client和MCP_Server通信

**关键文件**:
| 文件 | 职责 |
|------|------|
| `renderer/src/Game.vue` | 游戏主界面 |
| `renderer/src/Battle.vue` | 战斗界面 |
| `renderer/src/Cover.vue` | 封面/开始界面 |
| `renderer/src/settings.vue` | 设置页面 |
| `renderer/src/save_page.vue` | 存档管理 |
| `renderer/src/MainDialogue.ts` | 主对话逻辑 |
| `renderer/src/Infos.ts` | 信息面板数据 |
| `renderer/src/Character.ts` | 角色数据 |
| `stores/shared.ts` | 全局状态管理 |

---

## 3. 数据流：一次完整的指令模式交互

当玩家输入一条指令后，系统执行以下流程：

```
玩家输入指令
    │
    ▼
① Command_dialogue() [Dialogue.ts:298]
    │
    ├─→ ② chat_to_AI(ipt, "World") [World Agent]
    │       连接 /WorldMCP
    │       AI决定是否调用: add_world_info / add_NPC / complete_main_quest / abilityCheck / ...
    │       输出: 世界动态 + 行动总结
    │
    ├─→ ③ chat_to_AI(ipt, "player") [Player Agent]
    │       连接 /mcp
    │       AI决定是否调用: battle / changeStatus / addSkill / gainItem / minusItem
    │       输出: 第一人称沉浸式叙述
    │
    ├─→ ④ convert_broadcast_to_NPCs() [转述Agent]
    │       将Player Agent的输出转为第三人称客观事件
    │       广播给所有NPC
    │
    ├─→ ⑤ NPCs_respond() [NPC Agent]
    │       对每个NPC并行执行:
    │       a. decide_to_talk() → 连接 /NPCMCP_memory → 判断"知晓"/"回应"/""
    │       b. Talk_To_NPC() → 连接 /NPCMCP → 生成NPC回应
    │       c. NPCs_broadcast() → NPC之间的信息同步
    │
    ├─→ ⑥ 检查是否结局 (is_END)
    │       是 → chat_to_AI("", "End") → 生成结局
    │       否 → 继续
    │
    └─→ ⑦ 检查是否穿越世界 (is_change_world)
            是 → refresh_enemy() + summary_world()
            否 → 完成
```

---

## 4. 核心数据模型

### 4.1 Game类 (GM.ts)

```
Game
 ├── player_name: string
 ├── player: Player
 ├── NPCs: Map<string, NPC>          // 当前世界的非队友NPC
 ├── current_world: string           // 当前世界名（默认"奇点侦测站"）
 ├── worldViews: Map<string, WorldView>  // 所有世界
 ├── world_npc_map: Map<string, string>  // NPC→所属世界映射
 ├── quests: string                  // 支线任务文本
 ├── enemy: potential_enemy[]        // 三种敌人模板
 ├── logs: string[]                  // 游戏日志
 ├── text2Img_prompt: string[]       // 文生图提示词
 ├── summaryLogs: string[]           // 世界观总结
 ├── summaryLog_NPC: string[]        // NPC重要信息同步
 ├── DiceInfo: string                // 掷骰结果
 ├── transition: string             // 过场信息
 ├── is_END: boolean                 // 是否结束
 ├── last_world_prompt: string       // 上个世界提示词（用于总结）
 └── ending_prompt: string           // 结局提示词
```

### 4.2 WorldView类 (Worldview.ts)

```
WorldView
 ├── name: string                    // 世界名
 ├── baseLayer: string               // 基础设定（不可变）
 ├── dynamicLayer: string            // 动态事件（可追加）
 ├── stages: Map<number, GameStage>  // 阶段（从1开始）
 ├── currentStageIndex: number       // 当前阶段索引
 ├── isFinal: boolean                // 是否最终世界
 ├── transition: string             // 穿越过场文本
 ├── hasSpecial: boolean            // 是否有"痛苦共鸣"能力
 └── enemy_prompt: string           // 敌人生成提示词
```

### 4.3 GameStage接口

```typescript
interface GameStage {
  quest_name: string          // 当前任务名
  current_tone: string        // 世界基调
  stage: number               // 阶段编号
  limitation: string          // 该阶段的限制
  NPCs: string                // 可能遇到的NPC（逗号分隔，括号内为身份）
  result: string              // 阶段完成后的动态更新
  complete_condition: string  // 完成条件
}
```

### 4.4 NPC类 (NPCs.ts)

```
NPC (extends Character)
 ├── character_design: string         // 角色人设
 ├── preset_dialogue: string[]        // 预设对话示例
 ├── hate: boolean                    // 是否敌对
 ├── potential_member: boolean        // 是否为潜在队友
 ├── summary_prompt: string           // 世界总结
 ├── previous_prompt: string          // 长期记忆（星级标记）
 ├── current_prompt: string           // 当前轮次提示词
 ├── _conversationHistory: ConversationMessage[]  // 对话历史
 └── should_public_response: boolean  // 是否公开回应
```

### 4.5 Character基类 (Character.ts)

```
Character
 ├── name, hp, mp, CON, DEX, INT, EGO, morality, level, exp, gold
 ├── CombatAttribute: Skill | null    // 绑定的战斗技能
 ├── profile: string                  // base64头像
 ├── _skills: Skill[]                 // 技能列表
 ├── _items: Map<string, number>      // 物品（key格式: "item-{name}*#*#*{description}"）
 └── _dependent_infos: Map<string, number>  // 技能属性使用频次
```

---

## 5. 世界线性推进机制

游戏包含4个世界，按线性顺序推进：

```
奇点侦测站 → 齿轮 → 黯蚀 → 终焉(最终)
```

每个世界包含多个阶段（stage），阶段之间通过 `complete_main_quest` 函数推进。

世界穿越流程：
1. AI调用 `complete_main_quest` → `Game.advanceToNextStage()`
2. `WorldView.currentStageIndex` 递增
3. 如果 `currentStageIndex > stages.size`（当前世界全部完成）：
   - 如果是最终世界（`isFinal=true`）→ 触发结局 `Game.end()`
   - 否则 → 设置 `transition`，`current_world` 切换到 `world_map` 中的下一个世界
4. MCP_Client检测到 `is_change_world=true`：
   - 调用 `refresh_enemy()`（小模型通过TinyMCP生成新敌人）
   - 调用 `summary_world()`（小模型总结上个世界的上下文）

---

## 6. 配置文件

### 6.1 MCP_Server配置 (`MCP_Server/config.json`)
```json
{
  "server": {
    "port": 3000,
    "host": "127.0.0.1"
  }
}
```
加载逻辑在 `configLoader.ts` 中。

### 6.2 MCP_Client配置
MCP_Client的配置通过 `SharedState` 类管理（`settings.ts`），由前端设置页面通过 `/update_settings` API传入。

关键配置项：
- `baseurl` / `apikey` / `modelName`: 主模型API配置
- `mini_model_baseurl` / `mini_model_apikey` / `mini_model`: 小模型API配置
- `MCP_Server` / `port`: MCP_Server连接地址
- `img_generation`: 是否启用文生图
- `window_for_WorldView` / `window_for_command` / `window_for_NPC` / `window_for_NPC_Dialogue`: 对话窗口大小

---

## 7. 启动与运行

```bash
# 安装依赖
cd MCP_Server && npm install
cd ../MCP_Client && npm install
cd ../MCPGame && npm install

# 启动（需按顺序）
cd MCP_Server && npm run dev   # 先启动游戏服务器
cd MCP_Client && npm run dev   # 再启动AI客户端（会自动启动Electron）
```

打包：
```bash
cd MCP_Server && npm run package   # pkg打包
cd MCP_Client && npm run package   # pkg打包
cd MCPGame && npm run build:win    # Electron打包
```
