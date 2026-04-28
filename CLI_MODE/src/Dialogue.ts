/* CLI_MODE - Dialogue 核心对话逻辑
 *
 * 说明：
 * - 本文件基于 MCP_Client/src/Dialogue.ts 改造，去掉了 img_generation、战斗、喊话、私聊等功能
 * - 只保留 Command_dialogue（行动模式）
 * - 使用 @openai/agents 的 Agent + run() 实现 MCP 调用，与原版保持一致
 * - 增加了完整的 OpenAI 接口调用日志记录（通过拦截 openai client）
 */

import {
  Agent,
  run,
  MCPServerStreamableHttp,
  setDefaultOpenAIClient,
  setOpenAIAPI,
  setTracingDisabled,
  UserMessageItem,
  AssistantMessageItem,
  SystemMessageItem,
  AgentInputItem
} from '@openai/agents';
import OpenAI from 'openai';
import { SharedState } from './settings';
import Message from './Message';
import defaultConfig from './configs';
import { Logger, AICallLog } from './Logger';
import * as crypto from 'crypto';

// ──────────────────────────────────────────────
// HTTP 工具函数（重试3次）
// ──────────────────────────────────────────────
async function try_to_fet(
  mode: 'GET' | 'POST',
  url: string,
  post_value: any,
  need_return: boolean = true
): Promise<any> {
  let attempt = 3;
  while (attempt > 0) {
    try {
      if (mode === 'GET') {
        const response = await fetch(url);
        if (need_return) return response.json();
        return undefined;
      } else {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(post_value),
        });
        if (need_return) return response.json();
        return undefined;
      }
    } catch (error) {
      console.log(`[fetch] 请求失败: ${url}，正在重试... (剩余 ${attempt - 1} 次)`);
      attempt--;
    }
  }
  console.log(`[fetch] 彻底失败: ${url}`);
  if (post_value !== undefined) {
    console.log('[fetch] 以下信息未能给到游戏端:', post_value);
  }
  return undefined;
}

// ──────────────────────────────────────────────
// 带日志的 OpenAI 客户端包装
// 拦截 chat.completions.create 调用，记录完整 input/output
// ──────────────────────────────────────────────
function createLoggingOpenAIClient(
  apiKey: string,
  baseURL: string,
  logger: Logger,
  agent_type_getter: () => string
): OpenAI {
  const client = new OpenAI({
    apiKey,
    baseURL,
    dangerouslyAllowBrowser: true,
  });

  // 包装 chat.completions.create
  const original_create = client.chat.completions.create.bind(client.chat.completions);
  (client.chat.completions as any).create = async function (params: any, options?: any) {
    const call_id = crypto.randomUUID();
    const agent_type = agent_type_getter();
    const request_start_time = new Date().toISOString();

    let raw_output: any = null;
    let output_text = '';

    try {
      const result = await original_create(params, options);
      const response_received_time = new Date().toISOString();
      const duration_ms =
        new Date(response_received_time).getTime() - new Date(request_start_time).getTime();

      raw_output = result;
      // 兼容流式和非流式
      if (result && typeof result === 'object' && 'choices' in result) {
        output_text = result.choices?.[0]?.message?.content ?? '';
      }

      const log: AICallLog = {
        call_id,
        agent_type,
        request_start_time,
        response_received_time,
        duration_ms,
        input_messages: params?.messages ?? [],
        output_raw: raw_output,
        output_text,
      };
      logger.log_ai_call(log);

      return result;
    } catch (error) {
      const response_received_time = new Date().toISOString();
      const duration_ms =
        new Date(response_received_time).getTime() - new Date(request_start_time).getTime();
      const log: AICallLog = {
        call_id,
        agent_type,
        request_start_time,
        response_received_time,
        duration_ms,
        input_messages: params?.messages ?? [],
        output_raw: { error: String(error) },
        output_text: '',
      };
      logger.log_ai_call(log);
      throw error;
    }
  };

  return client;
}

// ──────────────────────────────────────────────
// Dialogue 类（CLI 精简版）
// ──────────────────────────────────────────────
export class Dialogue {
  private openai: OpenAI;
  private openai_mini: OpenAI;

  private mcpServer_Main: MCPServerStreamableHttp;
  private mcpServer_World: MCPServerStreamableHttp;
  private mcpServer_NPC: MCPServerStreamableHttp;
  private mcpServer_NPC_memory: MCPServerStreamableHttp;
  private mcpServer_tiny: MCPServerStreamableHttp;

  private is_change_world = false;

  // 当前正在调用的 agent 类型（用于日志）
  private current_agent_type = 'unknown';

  constructor(
    private settings: SharedState,
    private logger: Logger,
  ) {
    // 创建带日志的 OpenAI 客户端
    this.openai = createLoggingOpenAIClient(
      this.settings.apikey,
      this.settings.baseurl,
      this.logger,
      () => this.current_agent_type
    );

    this.openai_mini = createLoggingOpenAIClient(
      this.settings.mini_model_apikey || this.settings.apikey,
      this.settings.mini_model_baseurl || this.settings.baseurl,
      this.logger,
      () => this.current_agent_type + '_mini'
    );

    // MCP 服务连接
    const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;
    this.mcpServer_Main = new MCPServerStreamableHttp({ url: `${server}/mcp`, name: '游戏主系统' });
    this.mcpServer_World = new MCPServerStreamableHttp({ url: `${server}/WorldMCP`, name: '世界观系统' });
    this.mcpServer_NPC = new MCPServerStreamableHttp({ url: `${server}/NPCMCP`, name: 'NPC系统' });
    this.mcpServer_NPC_memory = new MCPServerStreamableHttp({ url: `${server}/NPCMCP_memory`, name: 'NPC长期记忆' });
    this.mcpServer_tiny = new MCPServerStreamableHttp({ url: `${server}/TinyMCP`, name: '小模型MCP' });

    setTracingDisabled(true);
    setDefaultOpenAIClient(this.openai as any);
    setOpenAIAPI('chat_completions');
  }

  // ──────────────────────────────────────────────
  // 历史消息截取
  // ──────────────────────────────────────────────
  private getLastNHistory(messages: Message[], n: number): Message[] {
    const history: Message[] = [];
    let i = messages.length - 1;
    while (i >= 0 && history.length < n) {
      const currentMessage = messages[i];
      if (currentMessage === undefined) { i--; continue; }
      history.push(currentMessage);
      i--;
    }
    return history.reverse();
  }

  // ──────────────────────────────────────────────
  // 连接 MCP 服务（带重试）
  // ──────────────────────────────────────────────
  private async connectMCP(mcp: MCPServerStreamableHttp): Promise<boolean> {
    for (let attempt = 0; attempt <= 3; attempt++) {
      try {
        await mcp.connect();
        return true;
      } catch (error) {
        // 继续重试
      }
    }
    return false;
  }

  // ──────────────────────────────────────────────
  // 获取 LLM 结果（Agent + run）
  // ──────────────────────────────────────────────
  private async get_LLM_result(
    agent: Agent,
    his: AgentInputItem[],
  ): Promise<string> {
    let attempt = 3;
    while (attempt > 0) {
      try {
        const result = await run(agent, his);
        return result.finalOutput ?? '';
      } catch (error) {
        console.log(`[LLM] 调用失败，正在重试... (剩余 ${attempt - 1} 次)`);
        console.log(error);
        attempt--;
      }
    }
    return '';
  }

  // ──────────────────────────────────────────────
  // 构建 Player Prompt
  // ──────────────────────────────────────────────
  private async build_Prompt_for_player(
    initialize: boolean = false,
    action: string | undefined = undefined,
    result: string | undefined = undefined
  ): Promise<string> {
    try {
      let res = defaultConfig.systemPrompt + '\n';
      const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;
      const jsonData = await try_to_fet('GET', `${server}/game/status`, undefined, true);
      const ego = jsonData.player.EGO;

      if (!this.is_change_world) {
        try {
          res += `**任务信息**:\n`;
          res += `现在玩家的主线任务有：\n${jsonData.quest_prompt}\n`;
          if (jsonData.quests.length > 0) {
            res += `现在玩家的支线任务有：${jsonData.quests}\n`;
          }
        } catch (e) { console.log('[prompt] 获取任务信息失败'); }

        try {
          if (jsonData.NPCs.length > 0) {
            const npc_names: string[] = jsonData.NPCs.map((x: any) => x.name);
            res += `**NPC信息**:\n当前已经生成了以下NPC：${npc_names}\n\n`;
          }
        } catch (e) { console.log('[prompt] 获取NPC信息失败'); }

        try {
          if (jsonData.player._partys.length > 0) {
            res += `**队友信息**:\n现在的玩家有以下队友：${jsonData.player._partys.map((p: any) => p.name).join(',')}\n\n`;
          }
        } catch (e) { console.log('[prompt] 获取队友信息失败'); }

        try {
          let level = jsonData.player.level;
          let CON = jsonData.player.CON;
          let DEX = jsonData.player.DEX;
          let INT = jsonData.player.INT;
          const gold = jsonData.player.gold;
          let denominator = 1;
          jsonData.player._partys.forEach((x: any) => {
            level += x.level; CON += x.CON; DEX += x.DEX; INT += x.INT; denominator++;
          });
          level = Math.ceil(level / denominator * 100) / 100;
          CON = Math.ceil(CON / denominator * 100) / 100;
          DEX = Math.ceil(DEX / denominator * 100) / 100;
          INT = Math.ceil(INT / denominator * 100) / 100;
          res += `\n**玩家队伍状态**:\n平均等级：${level}\n平均体质：${CON}\n平均感知：${DEX}\n平均智力：${INT}\n金钱：${gold}\n\n`;
        } catch (e) { console.log('[prompt] 获取玩家状态失败'); }

        try {
          if (jsonData.player._skills.length > 0) {
            res += `**技能信息**:\n现在玩家有以下技能：`;
            jsonData.player._skills.forEach((s: any) => { res += s.name + ','; });
            res = res.slice(0, res.length - 1) + '\n\n';
          }
          if (jsonData.player._partys.length > 0) {
            res += `队友技能信息：\n`;
          }
          for (let i = 0; i < jsonData.player._partys.length; i++) {
            res += jsonData.player._partys[i].name + ':';
            for (const s of jsonData.player._partys[i]._skills) {
              res += s.name + ',';
            }
            res = res.slice(0, res.length - 1) + '\n\n';
          }
        } catch (e) { console.log('[prompt] 获取技能信息失败'); }

        try {
          res += `**世界观信息**:\n现在玩家位于的世界的世界观如下：\n${jsonData.current_base_worldview} \n 有以下事件：\n${jsonData.dynamic_prompt}\n`;
          if (jsonData.summaryLogs.length > 0) {
            res += `**重要历史信息**：\n${Array.from(jsonData.summaryLogs)}\n`;
          }
        } catch (e) { console.log('[prompt] 获取世界观信息失败'); }

        if (initialize) {
          res += defaultConfig.initialize_prompt_player + '\n';
        }
      }

      const dice_info_json = await try_to_fet('GET', `${server}/game/get_dice_info`, undefined, true);
      if ((dice_info_json?.transition ?? '').length > 0) {
        res += defaultConfig.player_world_transition_prompt + '\n';
      }

      try {
        if (jsonData.special_prompt_player.length > 0) {
          res += '\n' + jsonData.special_prompt_player;
        }
      } catch (e) { console.log('[prompt] 获取特殊技能信息失败'); }

      if (action !== undefined && result !== undefined) {
        try {
          res += defaultConfig.player_from_world_prompt + '\n';
          if (ego >= defaultConfig.Ego_threshold_LESS) {
            res += '\n\n' + defaultConfig.Prompt_with_Ego;
          } else if (ego >= defaultConfig.Ego_threshold_danger) {
            res += '\n\n' + defaultConfig.Prompt_with_Less_Ego;
          } else {
            res += '\n\n' + defaultConfig.Prompt_without_Ego;
          }
        } catch (e) { console.log('[prompt] 获取EGO信息失败'); }
      }
      return res;
    } catch (error) {
      console.error('[prompt] build_Prompt_for_player 异常:', error);
      return '';
    }
  }

  // ──────────────────────────────────────────────
  // 构建 World Prompt
  // ──────────────────────────────────────────────
  private async build_Prompt_for_world(initialize: boolean): Promise<string> {
    try {
      let res = defaultConfig.world_prompt + '\n';
      const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;
      const jsonData = await try_to_fet('GET', `${server}/game/status`, undefined, true);

      if (jsonData.summaryLogs.length > 0) {
        res += `**重要历史信息**：\n${Array.from(jsonData.summaryLogs)}\n`;
      }

      try {
        res += `**世界观信息**:\n现在玩家位于的世界的世界观如下：\n${jsonData.current_base_worldview}`;
      } catch (e) { console.log('[prompt] 获取世界观信息失败'); }

      try {
        res += `**任务信息**:\n现在玩家的主线任务有：${jsonData.quest_prompt}\n`;
        if (jsonData.quests.length > 0) {
          res += `现在玩家的支线任务有：${jsonData.quests}\n`;
        }
      } catch (e) { console.log('[prompt] 获取任务信息失败'); }

      try {
        res += jsonData.NPC_prompt + '\n';
      } catch (e) { console.log('[prompt] 获取NPC提示词失败'); }

      try {
        if (jsonData.NPCs.length > 0) {
          const npc_names: string[] = jsonData.NPCs.map((x: any) => x.name);
          res += `**NPC信息**:\n当前已经生成了以下NPC：${npc_names.join(',')}\n`;
        }
        if (jsonData.player._partys.length > 0) {
          res += `现在的玩家有以下队友（也是生成的NPC）：${jsonData.player._partys.map((p: any) => p.name).join(',')}\n`;
        }
      } catch (e) { console.log('[prompt] 获取NPC信息失败'); }

      try {
        let level = jsonData.player.level;
        let CON = jsonData.player.CON;
        let DEX = jsonData.player.DEX;
        let INT = jsonData.player.INT;
        const gold = jsonData.player.gold;
        let denominator = 1;
        jsonData.player._partys.forEach((x: any) => {
          level += x.level; CON += x.CON; DEX += x.DEX; INT += x.INT; denominator++;
        });
        level = Math.ceil(level / denominator * 100) / 100;
        CON = Math.ceil(CON / denominator * 100) / 100;
        DEX = Math.ceil(DEX / denominator * 100) / 100;
        INT = Math.ceil(INT / denominator * 100) / 100;
        res += `\n**玩家队伍状态**:\n平均等级：${level}\n平均体质：${CON}\n平均感知：${DEX}\n平均智力：${INT}\n金钱：${gold}\n\n`;
      } catch (e) { console.log('[prompt] 获取玩家状态失败'); }

      try {
        if (jsonData.player._skills.length > 0) {
          res += `**技能信息**:\n现在玩家有以下技能：`;
          jsonData.player._skills.forEach((s: any) => { res += s.name + ','; });
          res = res.slice(0, res.length - 1) + '\n\n';
        }
      } catch (e) { console.log('[prompt] 获取技能信息失败'); }

      try {
        if (jsonData.special_prompt_world.length > 0) {
          res += '\n' + jsonData.special_prompt_world;
        }
      } catch (e) { console.log('[prompt] 获取特殊技能信息失败'); }

      if (initialize) {
        res += defaultConfig.initialize_prompt_player + '\n';
        res += defaultConfig.initialize_Prompt + '\n';
      }

      res += defaultConfig.world_output_prompt;
      return res;
    } catch (error) {
      console.error('[prompt] build_Prompt_for_world 异常:', error);
      return '';
    }
  }

  // ──────────────────────────────────────────────
  // 构建 refresh_enemy Prompt
  // ──────────────────────────────────────────────
  private async build_Prompt_for_refresh_enemy(): Promise<string> {
    try {
      let res = defaultConfig.world_prompt + '\n';
      const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;
      const jsonData = await try_to_fet('GET', `${server}/game/status`, undefined, true);

      try {
        res += `**世界观信息**:\n现在玩家位于的世界的世界观如下：\n${jsonData.current_base_worldview}`;
      } catch (e) { }

      try {
        res += `**任务信息**:\n现在玩家的主线任务有：${jsonData.quest_prompt}\n`;
        if (jsonData.quests.length > 0) {
          res += `现在玩家的支线任务有：${jsonData.quests}\n`;
        }
      } catch (e) { }

      try {
        let level = jsonData.player.level;
        let CON = jsonData.player.CON;
        let DEX = jsonData.player.DEX;
        let INT = jsonData.player.INT;
        const gold = jsonData.player.gold;
        let denominator = 1;
        jsonData.player._partys.forEach((x: any) => {
          level += x.level; CON += x.CON; DEX += x.DEX; INT += x.INT; denominator++;
        });
        level = Math.ceil(level / denominator * 100) / 100;
        CON = Math.ceil(CON / denominator * 100) / 100;
        DEX = Math.ceil(DEX / denominator * 100) / 100;
        INT = Math.ceil(INT / denominator * 100) / 100;
        res += `\n**玩家队伍状态**:\n平均等级：${level}\n平均体质：${CON}\n平均感知：${DEX}\n平均智力：${INT}\n金钱：${gold}\n\n`;
      } catch (e) { }

      res += defaultConfig.prompt_for_refresh_enemy;

      if ((jsonData.enemy_prompt ?? '').length > 0) {
        res += `\n${jsonData.enemy_prompt}`;
      }

      return res;
    } catch (error) {
      console.error('[prompt] build_Prompt_for_refresh_enemy 异常:', error);
      return '';
    }
  }

  // ──────────────────────────────────────────────
  // 构建完整消息列表（带历史截取）
  // ──────────────────────────────────────────────
  private async buildPrompt(
    ipt: string,
    type: string = 'player',
    initialize_Prompt: boolean = false,
    action: string | undefined = undefined,
    result: string | undefined = undefined
  ): Promise<Message[]> {
    const window_Map = new Map<string, number>([
      ['player', this.settings.window_for_command],
      ['World', this.settings.window_for_WorldView],
      ['NPC', this.settings.window_for_NPC],
    ]);

    let prompt = '';
    if (type === 'player') {
      prompt = await this.build_Prompt_for_player(initialize_Prompt, action, result);
    } else if (type === 'End') {
      const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;
      const jsonData = await try_to_fet('GET', `${server}/game/status`, undefined, true);
      prompt = jsonData.ending_prompt;
      return [new Message('system', prompt)];
    } else {
      prompt = await this.build_Prompt_for_world(initialize_Prompt);
    }

    if (type === 'player') {
      if (!initialize_Prompt) {
        this.settings.history.push(
          new Message('user', `玩家执行了以下行为：\n${action ?? ''}\n这导致世界发生了以下变化：\n${result ?? ''}`)
        );
      } else {
        this.settings.history.push(new Message('user', `当前世界动态：\n${result ?? ''}`));
      }
    } else if (type === 'World') {
      this.settings.world_history.push(new Message('user', ipt));
    }

    const res = type === 'player' ? [...this.settings.history] : [...this.settings.world_history];
    res.push(new Message('system', prompt));
    return this.getLastNHistory(res, window_Map.get(type) ?? this.settings.window_for_command);
  }

  // ──────────────────────────────────────────────
  // 通用 AI 调用函数
  // ──────────────────────────────────────────────
  private async chat_to_AI(
    ipt: string,
    type: string,
    initialize_Prompt: boolean = false,
    mcpServer: MCPServerStreamableHttp | undefined = undefined,
    action: string | undefined = undefined,
    result: string | undefined = undefined
  ): Promise<string | undefined> {
    try {
      this.current_agent_type = type;

      const messages = await this.buildPrompt(ipt, type, initialize_Prompt, action, result);
      const res: AgentInputItem[] = messages.map(value => {
        if (value.role === 'system') {
          return { role: 'system', content: value.content } as SystemMessageItem;
        } else if (value.role === 'user') {
          return { role: 'user', content: value.content } as UserMessageItem;
        } else {
          return {
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: value.content }],
          } as AssistantMessageItem;
        }
      });

      if (type === 'End') {
        const agent = new Agent({
          name: 'Agent',
          instructions: '你不再是一个LLM Assistant，而是一个智能的文字冒险游戏系统，现在游戏结束，请仿照《辐射》系列的风格，为每个世界和NPC提供结局叙述。（信息不足的NPC可以忽略）',
          mcpServers: [],
          model: this.settings.modelName,
        });
        const res_msg = await this.get_LLM_result(agent, res);
        this.settings.display_history.push(res_msg ?? '...');
        return res_msg;
      }

      if (mcpServer === undefined) return undefined;

      const mcpServers: MCPServerStreamableHttp[] = [];
      const connected = await this.connectMCP(mcpServer);
      if (connected) {
        mcpServers.push(mcpServer);
        console.log(`[MCP] 连接完成: ${type}`);
      } else {
        console.warn(`[MCP] 连接失败: ${type}，将不使用 MCP 工具`);
      }

      const agent = new Agent({
        name: 'Agent',
        instructions: '你不再是一个LLM Assistant，而是一个智能的文字冒险游戏系统，现在请你智能地调用MCP中的函数。',
        mcpServers,
        model: this.settings.modelName,
      });

      let res_msg = await this.get_LLM_result(agent, res);
      const res_Message = new Message('assistant', res_msg ?? '');
      const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;

      if (connected) {
        await mcpServer.close();
      }

      if (type === 'player') {
        const dice_info_json = await try_to_fet('GET', `${server}/game/get_dice_info`, undefined, true);
        const dice_info = (dice_info_json?.dice_info ?? '').length > 0
          ? `【${dice_info_json.dice_info}】`
          : '';
        this.settings.history.push(res_Message);
        this.settings.display_history.push(dice_info + (res_msg ?? '...'));
        return res_msg;
      } else if (type === 'World') {
        const game_res = await try_to_fet('GET', `${server}/game/get_dice_info`, undefined, true);
        if ((game_res?.transition ?? '').length > 0) {
          res_msg += '\n **！玩家推进剧情**\n' + game_res.transition;
        }
        this.settings.world_history.push(new Message('assistant', res_msg ?? ''));
        return res_msg;
      }
    } catch (error) {
      console.error(`[chat_to_AI] type=${type} 异常:`, error);
    }
  }

  // ──────────────────────────────────────────────
  // 将 Player 行为转述给 NPC
  // ──────────────────────────────────────────────
  private async convert_broadcast_to_NPCs(ipt: string): Promise<void> {
    if (ipt.length === 0) return;
    try {
      const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;
      const jsonData = await try_to_fet('GET', `${server}/game/status`, undefined, true);
      if (jsonData.NPCs.length === 0 && jsonData.player._partys.length === 0) return;

      const sys_prompt: SystemMessageItem = {
        role: 'system',
        content: defaultConfig.player_movement_to_npc_prompt,
      };
      const ipt_player: UserMessageItem = { role: 'user', content: ipt };
      const ipt_msgs: AgentInputItem[] = [ipt_player, sys_prompt];

      this.current_agent_type = 'broadcast_convert';
      const agent = new Agent({
        name: 'Agent',
        instructions: '你不再是一个LLM Assistant，而是一个文字冒险游戏中为各个NPC转述用户行为的智能系统。',
        model: this.settings.modelName,
      });
      const res_msg = await this.get_LLM_result(agent, ipt_msgs);
      await try_to_fet('POST', `${server}/broadcastPrompt`, { prompt: res_msg }, false);
    } catch (error) {
      console.log('[broadcast] 为NPC广播行为失败:', error);
    }
  }

  // ──────────────────────────────────────────────
  // NPC 决策（是否回应）
  // ──────────────────────────────────────────────
  private async decide_to_talk(
    his: AgentInputItem[],
    name: string
  ): Promise<string> {
    try {
      this.current_agent_type = `NPC_decide_${name}`;
      const mcpServer_NPC = new MCPServerStreamableHttp({
        url: `http://${this.settings.MCP_Server}:${this.settings.port}/NPCMCP_memory`,
        name: 'NPC长期记忆更新系统',
      });
      const mcpServers: MCPServerStreamableHttp[] = [];
      const connected = await this.connectMCP(mcpServer_NPC);
      if (connected) mcpServers.push(mcpServer_NPC);

      const agent = new Agent({
        name: 'Agent',
        instructions: '你不再是一个LLM Assistant，而是一个智能的文字冒险游戏中的NPC。',
        mcpServers,
        model: this.settings.modelName,
      });
      const res_msg = await this.get_LLM_result(agent, his);

      const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;
      await try_to_fet('POST', `${server}/game/add_NPC_last_info`, { name }, false);
      if (connected) await mcpServer_NPC.close();
      return res_msg;
    } catch (error) {
      console.log('[decide_to_talk] 异常:', error);
      return '';
    }
  }

  // ──────────────────────────────────────────────
  // 获取 NPC 历史消息
  // ──────────────────────────────────────────────
  private async get_NPC_history(
    npc: string,
    mode: string,
    ipt: string,
    is_decide_to_talk: boolean
  ): Promise<AgentInputItem[]> {
    try {
      const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;
      const jsonData = await try_to_fet('POST', `${server}/game/get_NPC`, { name: npc }, true);
      const messages: any[] = [];
      const s: UserMessageItem = { role: 'user', content: ipt };
      const previous = jsonData.previous_prompt;
      const current = jsonData.current_prompt;

      const mode_prompt_map = new Map<string, string>([
        ['public', '你正在参与公共聊天，所有玩家和NPC都能看到你的发言。请只回复你的发言信息，不要包含身体语言/表情变化等其他信息。请根据对话上下文以及MCP中提供的工具决定回应以及行动。'],
        ['private', '你正在与玩家进行私人对话，只有你们能看见这些消息。请只回复你的发言信息，不要包含身体语言/表情变化等其他信息。请根据对话上下文以及MCP中提供的工具决定回应以及行动。'],
        ['reaction', '你刚刚观察到玩家的行动，请根据你的角色性格和当前情境，自然地做出反应。请只回复你的发言信息，不要包含身体语言/表情变化等其他信息。你可以使用MCP中提供的工具来执行相应的动作。'],
      ]);

      const context_prefix_map = new Map<string, string>([
        ['public', '【公聊】'],
        ['private', '【私聊】'],
        ['action', ''],
      ]);

      if (is_decide_to_talk) {
        let basePrompt = `# 角色信息\n${jsonData.character_design}\n\n# 重要记忆（按相关度排序）\n${previous}`.trim();
        if (ipt.length > 0) {
          messages.push(s);
          basePrompt += defaultConfig.DECIDE_TO_TALK_dialogue_prompt;
        } else {
          basePrompt += defaultConfig.DECIDE_TO_TALK_prompt;
          basePrompt += `\n# 当前事件\n${current ?? ''}`.trim();
        }
        messages.push({ role: 'system', content: basePrompt });
        return messages;
      }

      let basePrompt = `# 角色信息\n${jsonData.character_design}\n\n# 重要记忆（按相关度排序）\n${previous}\n\n# 当前情境\n${current ?? ''}`.trim();
      const relevantHistory = jsonData._conversationHistory;
      const user_input: string[] = [];

      if (relevantHistory.length > 0) {
        relevantHistory.forEach((msg: any) => {
          if (msg.message.length > 0) {
            const contextPrefix = context_prefix_map.get(msg.context) ?? '';
            if (msg.isRespond) {
              if (user_input.length > 0) {
                messages.push({ role: 'user', content: user_input.join('\n') });
                user_input.length = 0;
              }
              messages.push({ role: 'assistant', content: `${msg.message}` });
            } else {
              if (msg.context === 'action') {
                user_input.push(`${msg.message}`);
              } else {
                user_input.push(`${contextPrefix}【${msg.speaker}】: ${msg.message}`);
              }
            }
          }
        });
      }
      if (user_input.length > 0) {
        messages.push({ role: 'user', content: user_input.join('\n') });
        user_input.length = 0;
      }
      if (ipt.length > 0) messages.push(s);

      basePrompt += `\n请你在决定回复的同时，智能地判断是否要调用以下函数：\n- \`add_character_design\` 更改自身人设\n- \`Betrayal\` 背叛玩家并发起攻击\n- \`add_to_potential_member\` 成为玩家可以招募的队友\n- \`summary_to_Player\` NPC给出的关键信息同步到世界观中\n**请注意，不要称呼玩家为"玩家"，这样会破坏沉浸感，请结合你的角色设定以及上下文，给玩家一个称呼（如"新兵"/"哥们"等）**`;

      if (relevantHistory.filter((msg: any) => msg.isRespond).length <= 5 && jsonData.preset_dialogue.length > 0) {
        basePrompt += `\n\n# 对话示例\n${jsonData.preset_dialogue.join('\n')}`.trim();
      }
      basePrompt += `\n# 对话规则\n${mode_prompt_map.get(mode) ?? mode_prompt_map.get('public')}\n**请注意，你的回复无须加入自己的名字**`;

      messages.push({ role: 'system', content: basePrompt });

      if (messages.length > this.settings.window_for_NPC_Dialogue * 2) {
        return messages.slice(-this.settings.window_for_NPC_Dialogue * 2);
      }
      return messages;
    } catch (error) {
      console.log('[get_NPC_history] 异常:', error);
      return [];
    }
  }

  // ──────────────────────────────────────────────
  // 与单个 NPC 对话
  // ──────────────────────────────────────────────
  private async Talk_To_NPC(name: string, ipt: string, mode: string = 'reaction'): Promise<string> {
    try {
      const input_item = await this.get_NPC_history(name, mode, ipt, false);
      const is_talk = await this.decide_to_talk(
        await this.get_NPC_history(name, mode, ipt, true),
        name
      );

      const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;

      if (is_talk === '知晓') {
        await try_to_fet('POST', `${server}/game/add_NPC_last_info`, { name }, false);
        return '';
      } else if (is_talk === '回应') {
        await try_to_fet('POST', `${server}/game/add_NPC_last_info`, { name }, false);
        const jsonData = await try_to_fet('POST', `${server}/game/get_NPC`, { name }, true);
        if (!jsonData.should_public_response) return '';

        try {
          this.current_agent_type = `NPC_talk_${name}`;
          const mcpServer_NPC = new MCPServerStreamableHttp({
            url: `${server}/NPCMCP`,
            name: 'NPC系统',
          });
          const mcpServers: MCPServerStreamableHttp[] = [];
          const connected = await this.connectMCP(mcpServer_NPC);
          if (connected) mcpServers.push(mcpServer_NPC);

          const agent = new Agent({
            name: 'Agent',
            instructions: '你不再是一个LLM Assistant，而是一个智能的文字冒险游戏中的NPC。',
            mcpServers,
            model: this.settings.modelName,
          });
          const res_msg = await this.get_LLM_result(agent, input_item);
          if (connected) await mcpServer_NPC.close();
          await try_to_fet('POST', `${server}/game/add_NPC_last_info`, { name }, false);
          return res_msg;
        } catch (error) {
          console.log(`[Talk_To_NPC] ${name} 对话异常:`, error);
          return '';
        }
      } else {
        return '';
      }
    } catch (error) {
      console.log(`[Talk_To_NPC] ${name} 异常:`, error);
      return '';
    }
  }

  // ──────────────────────────────────────────────
  // NPC广播
  // ──────────────────────────────────────────────
  private async NPCs_broadcast(npc: string, npcs: string[], results: string[]): Promise<void> {
    try {
      if (npcs.length !== results.length) return;
      const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;
      let my_response = '';
      for (let idx = 0; idx < npcs.length; idx++) {
        if ((results[idx] ?? '').length === 0) continue;
        const responser = npcs[idx];
        if (responser === npc) {
          my_response = results?.[idx] ?? '';
        } else {
          await try_to_fet(
            'POST',
            `${server}/game/addPrompt`,
            { name: npc, speaker: responser, message: results[idx], mode: 'public' },
            false
          );
        }
      }
      if (my_response.length > 0) {
        await try_to_fet(
          'POST',
          `${server}/game/addPrompt`,
          { name: npc, speaker: npc, message: my_response, mode: 'public' },
          false
        );
        this.settings.display_history.push(`<NPC_respond>${npc}:${my_response}</NPC_respond>`);
      }
    } catch (error) {
      console.log('[NPCs_broadcast] 广播异常:', error);
    }
  }

  // ──────────────────────────────────────────────
  // NPC 集体响应
  // ──────────────────────────────────────────────
  private async NPCs_respond(): Promise<void> {
    const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;
    const jsonData = await try_to_fet('GET', `${server}/game/status`, undefined, true);
    const npcs: string[] = [];
    for (const npc of jsonData.player._partys) npcs.push(npc.name);
    for (const npc of jsonData.NPCs) npcs.push(npc.name);
    if (npcs.length > 0) {
      const results = await Promise.all(npcs.map(npc => this.Talk_To_NPC(npc, '', 'reaction')));
      for (const npc of npcs) {
        await this.NPCs_broadcast(npc, npcs, results);
      }
    }
  }

  // ──────────────────────────────────────────────
  // 刷新敌人（小模型）
  // ──────────────────────────────────────────────
  public async refresh_enemy(): Promise<void> {
    try {
      const his: AgentInputItem[] = [];
      this.getLastNHistory(this.settings.history, this.settings.window_for_command).forEach(value => {
        if (value.role === 'system') {
          his.push({ role: 'system', content: value.content } as SystemMessageItem);
        } else if (value.role === 'user') {
          his.push({ role: 'user', content: value.content } as UserMessageItem);
        } else {
          his.push({
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: value.content }],
          } as AssistantMessageItem);
        }
      });

      const refresh_enemy: SystemMessageItem = {
        role: 'system',
        content: await this.build_Prompt_for_refresh_enemy(),
      };
      his.push(refresh_enemy);

      const mcpServers: MCPServerStreamableHttp[] = [];
      const connected = await this.connectMCP(this.mcpServer_tiny);
      if (connected) mcpServers.push(this.mcpServer_tiny);

      if (connected) {
        this.current_agent_type = 'refresh_enemy_mini';
        // 小模型用 mini openai client
        setDefaultOpenAIClient(this.openai_mini as any);
        const agent = new Agent({
          name: 'Agent',
          instructions: '你不再是一个LLM Assistant，而是一个游戏场景分析代理。',
          model: this.settings.mini_model,
          mcpServers,
        });
        await this.get_LLM_result(agent, his);
        await this.mcpServer_tiny.close();
        // 恢复主模型客户端
        setDefaultOpenAIClient(this.openai as any);
      }
    } catch (error) {
      console.log('[refresh_enemy] 异常:', error);
    }
  }

  // ──────────────────────────────────────────────
  // 总结上个世界（小模型）
  // ──────────────────────────────────────────────
  public async summary_world(): Promise<void> {
    try {
      const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;
      const jsonData = await try_to_fet('GET', `${server}/game/status`, undefined, true);
      const his: AgentInputItem[] = [
        { role: 'user', content: jsonData.last_world_prompt } as UserMessageItem,
        { role: 'system', content: defaultConfig.compress_prompt } as SystemMessageItem,
      ];

      this.current_agent_type = 'summary_world_mini';
      setDefaultOpenAIClient(this.openai_mini as any);
      const agent = new Agent({
        name: 'Agent',
        instructions: '你不再是一个LLM Assistant，而是一个游戏世界观上下文总结的专家。',
        model: this.settings.mini_model,
        mcpServers: [],
      });
      const res = await this.get_LLM_result(agent, his);
      setDefaultOpenAIClient(this.openai as any);

      await try_to_fet('POST', `${server}/game/addSummary`, { summary: res }, false);
    } catch (error) {
      console.log('[summary_world] 异常:', error);
    }
  }

  // ──────────────────────────────────────────────
  // 主入口：行动模式 Command_dialogue
  // ──────────────────────────────────────────────
  public async Command_dialogue(ipt: string, initialize_Prompt: boolean = false): Promise<void> {
    const server = `http://${this.settings.MCP_Server}:${this.settings.port}`;

    // 清空上一轮掷骰结果
    await try_to_fet('GET', `${server}/game/clean_dice_info`, undefined, false);

    // 获取穿越前的世界
    const jsonData_before = await try_to_fet('GET', `${server}/game/status`, undefined, true);
    const world_before = jsonData_before.current_world;

    // World Agent 处理
    console.log('\n[World Agent] 正在处理世界观...');
    const res_world = await this.chat_to_AI(ipt, 'World', initialize_Prompt, this.mcpServer_World);

    // 检测世界变化
    const jsonData = await try_to_fet('GET', `${server}/game/status`, undefined, true);
    const world_after = jsonData.current_world;
    if (world_after !== world_before) {
      this.is_change_world = true;
      console.log(`[世界穿越] ${world_before} → ${world_after}`);
    }

    // Player Agent 处理
    console.log('\n[Player Agent] 正在生成玩家视角...');
    const res_player = await this.chat_to_AI(
      ipt, 'player', initialize_Prompt, this.mcpServer_Main, ipt, res_world
    );

    // 转述给 NPC
    await this.convert_broadcast_to_NPCs(res_player ?? '');

    // 检查是否结局
    if (jsonData.is_END) {
      console.log('\n[结局] 游戏结束，生成结局叙述...');
      await this.chat_to_AI('', 'End', false, undefined);
    } else {
      // NPC 响应
      console.log('\n[NPC] NPC 响应中...');
      await this.NPCs_respond();
    }

    // 世界穿越后处理
    if (this.is_change_world && !jsonData.is_END) {
      console.log('\n[穿越] 刷新敌人和世界总结...');
      await this.refresh_enemy();
      await this.summary_world();
    }

    this.is_change_world = false;
  }
}
