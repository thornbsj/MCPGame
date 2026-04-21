# SOP-04: 游戏系统扩展指南

> 本文档面向AI开发者，提供添加新世界、新NPC、新阶段、新技能等游戏内容的具体操作步骤。

---

## 1. 添加新世界

### 1.1 世界配置结构

每个世界由 `WorldSettings` 接口定义（`defaultconfig.ts`）：

```typescript
interface WorldSettings {
  world_name: string           // 世界名（唯一标识符）
  world_base_layer: string     // 基础设定文本（长文本，不可变）
  world_stages: Map<number, GameStage>  // 阶段列表
  world_transition: string     // 穿越到下一世界的过场文本
  world_hasSpecial: boolean    // 玩家是否有特殊能力
  isFinal: boolean             // 是否是最终世界
  enemy_prompt: string         // 敌人生成的额外提示词
}
```

### 1.2 添加步骤

**步骤1**: 在 `default_world_configs.ts` 中创建世界配置

参照现有世界的结构（如 `world_setting_1`），创建新的世界配置：

```typescript
import { WorldSettings } from "./defaultconfig";
import { GameStage } from "./Worldview";

// 定义每个阶段
const world5_stage1: GameStage = {
  quest_name: '任务名称',
  current_tone: '世界基调描述',
  stage: 1,
  limitation: '该阶段不允许发生的事情',
  NPCs: '角色A（身份1）,角色B（身份2）',  // 逗号分隔，括号内为身份
  result: '阶段完成后的世界变化',
  complete_condition: '完成条件（可为空字符串）'
};

// 定义世界
export const world_setting_5: WorldSettings = {
  world_name: "新世界名",
  world_base_layer: `详细的世界观设定...`,
  world_stages: new Map<number, GameStage>([
    [1, world5_stage1],
    [2, world5_stage2],
    // ...
  ]),
  world_transition: "穿越过场描述...",
  world_hasSpecial: false,  // 或 true
  isFinal: false,           // 是否最终世界
  enemy_prompt: ""          // 敌人生成的额外提示
};
```

**步骤2**: 在 `defaultconfig.ts` 中注册

```typescript
import { world_setting_5 } from "./default_world_configs";

// 在 world_settings 数组中添加
world_settings: [
  world_setting_1, world_setting_2, world_setting_3, world_setting_4,
  world_setting_5  // 新增
],
```

**步骤3**: 更新世界地图

在 `defaultconfig.ts` 中更新 `world_map`，建立世界间的线性推进关系：

```typescript
world_map: new Map<string, string>([
  ["奇点侦测站", "齿轮"],
  ["齿轮", "黯蚀"],
  ["黯蚀", "终焉"],
  ["终焉", "新世界名"]  // 新增：终焉之后到新世界
]),
```

如果新世界是最终世界，将其 `isFinal` 设为 `true`。

**步骤4**: 添加对应NPC预设

新世界中 `NPCs` 字段提到的角色需要在 `default_NPC_config.ts` 中有预设配置（见第2节）。

### 1.3 世界穿越的自动流程

当玩家完成某个世界的所有阶段后：
1. `Game.advanceToNextStage()` 检测到 `worldView.isComplete()`
2. 设置 `transition` 文本
3. `current_world` 自动切换到 `world_map` 中的下一个世界
4. MCP_Client检测到 `is_change_world=true`
5. 自动执行 `refresh_enemy()`（生成新世界敌人）和 `summary_world()`（总结上个世界）

---

## 2. 添加新NPC

### 2.1 NPC预设结构

每个NPC预设由 `NPC_presets` 接口定义（`defaultconfig.ts`）：

```typescript
interface NPC_presets {
  name: string            // 名字（全局唯一标识符）
  identity: string        // 身份描述
  presets: string         // 预设人设（长文本，给AI的完整角色指导）
  preset_dialogue: string[]  // 预设对话示例（指导AI的语气风格）
}
```

### 2.2 添加步骤

**步骤1**: 在 `default_NPC_config.ts` 中创建NPC预设

```typescript
import { NPC_presets } from "./defaultconfig";

export const NewCharacter: NPC_presets = {
  name: "新角色名",
  identity: "角色身份",
  presets: `
**角色定位**：你是[角色名]，[世界名]的[身份]。

**核心信念与知识**：
1. [信念1]
2. [信念2]

**行为与对话风格**：
- [风格1]
- [风格2]

【回应偏好】
- [偏好1]
- [偏好2]
`.trim(),
  preset_dialogue: [
    `**玩家**：[问题1]
**角色名**：[回答1]`.trim(),
    `**玩家**：[问题2]
**角色名**：[回答2]`.trim(),
  ]
};
```

**步骤2**: 在 `default_NPC_config.ts` 末尾导出

**步骤3**: 在 `defaultconfig.ts` 中注册

```typescript
import { NewCharacter } from "./default_NPC_config";

npcs: [
  Roland, charm_scientist, /* ...现有NPC */, NewCharacter
],
```

**步骤4**: 在世界配置的 `NPCs` 字段中引用

在对应世界的某个 `GameStage.NPCs` 中添加：
```
"罗兰（男性教官）,...,新角色名（身份描述）"
```

### 2.3 NPC人设编写要点

1. **角色定位**：明确NPC在世界中的角色和立场
2. **核心信念**：2-3条核心信念，决定NPC的决策倾向
3. **对话风格**：具体的语言特征（如"冷静剖析"、"带口音"）
4. **回应偏好**：定义NPC在哪些场景下更愿意回应，避免NPC过度或过少互动
5. **预设对话**：3-4条示例，展示NPC的语气和态度。当NPC对话次数≤5时会使用这些示例

### 2.4 NPC被添加到游戏中的流程

1. World Agent在合适时机调用 `add_NPC` MCP工具
2. `add_NPC` 的 `name` 参数必须在预设列表中（否则返回"无此预设人物"）
3. `Game.add_NPC()` 从 `defaultConfig.npcs` 中查找匹配的预设
4. 创建NPC实例，设置属性（CON/DEX/INT等由AI指定）
5. NPC被加入 `Game.NPCs` Map
6. `buildPrompt("新增角色{name}")` 通知其他NPC

---

## 3. 添加新阶段/任务

### 3.1 阶段配置详解

```typescript
interface GameStage {
  quest_name: string          // 主线任务名（显示在任务面板）
  current_tone: string        // 世界基调（影响AI的叙事氛围）
  stage: number               // 阶段编号（从1开始，线性递增）
  limitation: string          // 限制条件（AI不能让以下事情发生）
  NPCs: string                // 该阶段可能出现的NPC
  result: string              // 完成后的世界状态变化
  complete_condition: string  // 完成条件（为空则AI自行判断）
}
```

### 3.2 在现有世界中添加阶段

在 `default_world_configs.ts` 中，向对应世界的 `world_stages` Map 添加新条目：

```typescript
const world1_stage_new: GameStage = {
  quest_name: '新任务名称',
  current_tone: '更新后的世界基调',
  stage: 4,  // 接在现有阶段之后
  limitation: '新的限制',
  NPCs: '新NPC（身份）',
  result: '完成后的变化',
  complete_condition: '明确的完成条件'
};
```

然后在世界的 `world_stages` Map中添加该阶段。

### 3.3 limitation字段的重要性

`limitation` 是控制AI行为的关键约束。它告诉World Agent哪些事情不能在当前阶段发生，否则会破坏后续阶段的剧情设计。

示例：
- "当前阶段不能让玩家有路径能够启动逃离程序"
- "不能让玩家察觉'影魔'这一生物的真相或本质"
- "不能让玩家进入逃生舱"

---

## 4. 战斗系统详解

### 4.1 战斗触发

战斗有两种触发方式：

1. **与NPC/队友战斗**：AI调用 `battle` MCP工具，传入NPC名称数组
2. **与刷新的敌人战斗**：前端点击"战斗"按钮，调用 `GET /game/BattleBtn`

### 4.2 战斗流程（Battle.ts）

```
1. 按DEX排序决定行动顺序
2. 构建双方元数据（头像、技能、HP、名字）
3. 回合循环：
   a. 按DEX顺序行动
   b. 计算格挡率 = min(0.7, max(0.1 + (防守方DEX-攻击方DEX)*0.05, 0))
   c. 如果未格挡，计算伤害
   d. 技能克制计算（CON>DEX>INT>CON，剪刀石头布）
      - 克制：advantage = 1.0
      - 同属性：advantage = 0.9
      - 被克：advantage = 0.8
      - 无技能：advantage = 0.9（攻击方）/ 1.0（防守方无技能）
      - badass技能：advantage = 1.0（攻击方）/ 0.9（防守方badass）
   e. 基础伤害 = 攻击属性值 * advantage
   f. 随机波动 ±50%
   g. 减去防御减免（CON*0.2 或 INT*0.2）
   h. 最低1点伤害
   i. 计算连击率 = min(0.5, max(0.05*(攻击方DEX-防守方DEX), 0))
   j. 如果连击，再攻击一次
4. 战斗结束条件：敌方全灭 或 玩家HP<=0
```

### 4.3 战后处理（GM.ts: battle()）

```
1. 如果玩家死亡 → 返回战斗日志（不自动复活）
2. 掉落物：badass必定掉落，其他50%概率
3. 血量保底：max(当前HP + CON*2, 25%最大HP)
4. 经验分配：基于敌人类型（100/200/300）+ 等级差 + 属性差
5. 金钱获取：基于敌人类型（10/30/50）
6. 通知NPC："玩家一行人战胜了{敌人}"
```

### 4.4 敌人属性计算（enemy.ts: CalculateAttributes）

```
regular: CON/DEX/INT = 队伍平均值 * 0.9
elite:   CON/DEX/INT = 队伍平均值 * 1.0
badass:  CON/DEX/INT = 队伍平均值 * 1.0, dependent="badass"(克制所有)
HP = (30 + 5*level + CON*level) * 0.7
MP = 10 + 3*level + INT*level
```

---

## 5. 属性检定系统详解

### 5.1 检定流程（abilityCheck）

```
1. 难度映射：easy=8, mid=12, hard=16, extreme=20
2. 计算队伍平均属性（玩家 + 所有队友取平均）
3. 等级调整：每3级DC+1
4. 属性加值 = floor((相关属性 - 10) / 2)
5. 技能加值 = usedSkill ? 2 : 0
6. 掷d20 + 总加值 vs 调整后DC
7. 自然1 = 大失败，自然20 = 大成功
8. 超过DC+5 = 大成功，超过DC = 成功，低于DC-5 = 大失败，其他 = 失败
```

### 5.2 结果影响

检定结果存储在 `Game.DiceInfo` 中，Player Agent下次构建Prompt时会读取并显示：
```
【大成功/成功/失败/大失败】
```

---

## 6. 结局系统

### 6.1 结局判定

当玩家完成最终世界的所有阶段后，触发 `Game.end()`：

```typescript
// 阈值
morality_threshold = 50
EGO_threshold = 25

// 4种结局
if (morality >= 50 && EGO >= 25) → 高道德高自我结局
if (morality >= 50 && EGO < 25) → 高道德低自我结局
if (morality < 50 && EGO >= 25) → 低道德高自我结局
if (morality < 50 && EGO < 25) → 低道德低自我结局
```

### 6.2 结局提示词生成

`Game.end()` 生成结局提示词，包含：
1. 所有不属于"奇点侦测站"的世界观基础设定
2. 所有NPC的角色信息 + 重要记忆
3. 对应结局大意

提示词存储在 `Game.ending_prompt` 中，由Player Agent生成最终结局叙述。

### 6.3 修改结局

编辑 `defaultconfig.ts` 中的：
- `morality_threshold` / `EGO_threshold` — 调整阈值
- `ending_with_high_EGO_and_high_morality` 等 — 修改结局文本

---

## 7. 特殊能力系统

### 7.1 "痛苦共鸣"能力

当前游戏中，从第2个世界（齿轮）开始，玩家拥有"痛苦共鸣"特殊能力。

**配置位置**：
- 世界设定：`world_hasSpecial: true`（从齿轮世界开始）
- 世界Agent提示词：`defaultConfig.special_prompt`
- 玩家Agent提示词：`defaultConfig.special_prompt_player`

**效果**：
- 感知他人痛苦：消耗5点EGO
- 让NPC互相感知痛苦：消耗20点EGO

### 7.2 添加新特殊能力

1. 在 `defaultconfig.ts` 中添加新的特殊能力提示词
2. 在 `Worldview.ts` 的 `get_special_world()` / `get_special_player()` 中添加逻辑
3. 在 `Dialogue.ts` 的 `build_Prompt_for_player()` / `build_Prompt_for_world()` 中引用

---

## 8. 存档系统

### 8.1 存档结构

存档为JSON格式，包含Game类的完整序列化：

```json
{
  "player_name": "...",
  "player": { ... },
  "NPCs": [ ... ],
  "current_world": "...",
  "world_infos": [ [world_name, world_json], ... ],
  "world_npc_map": [ ... ],
  "quests": "...",
  "enemy": [ ... ],
  "logs": [ ... ],
  "summaryLogs": [ ... ],
  "summaryLog_NPC": [ ... ],
  "is_END": false,
  "ending_prompt": "",
  "last_world_prompt": ""
}
```

### 8.2 注意事项

- 存档使用相对路径（`save1.sav` ~ `save6.sav`），与进程工作目录绑定
- 加载存档时，如果 `WorldView.enemy_prompt` 为空，会从 `defaultConfig.world_settings` 中补全
- NPC的 `_conversationHistory` 和 `should_public_response` 在存档中保留

---

## 9. 已知设计限制与改进方向

1. **世界线性推进**：世界只能按固定顺序推进（由`world_map`定义），不支持自由选择
2. **NPC名称唯一性**：NPC以名字作为唯一标识，重名会导致问题
3. **物品系统简单**：物品没有装备系统，`gainItem`/`minusItem`仅做记录，实际效果需通过`changeStatus`实现
4. **战斗系统自动**：战斗全自动执行，玩家无法干预战斗过程
5. **NPC对话不同步**：主对话和NPC对话是分离的，NPC的对话不会自动出现在主对话中（需要NPC调用`summary_to_Player`同步）
6. **对话窗口有限**：NPC的对话历史受窗口大小限制，超出部分会被截断（长期记忆通过`update_system_memory`解决）
