/* eslint-disable prettier/prettier */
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
} from '@openai/agents'
import AsyncOpenAI from 'openai'
import defaultConfig from './configs';
import { textToImage } from './Text2Img';
import img_dict from './img_profiles';
import Message from './Message'
import { SharedState } from './settings';
import { json } from 'body-parser';
import { config } from 'process';

export interface NPC_card{
  profile: string
  hp: number
  name: string
  type: string
}

async function try_to_fet(mode:"GET"|"POST", url:string, post_value:any, need_return:boolean=true){
  let attempt = 3
  while(attempt>0){
    try{
    if(mode == 'GET'){
      const response = await fetch(url)
      if(need_return){
        return response.json()
      }
      return undefined
    } else {
      const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(post_value)
        })
      if(need_return){
          return response.json()
        }
        return undefined
      }
    } catch (error){
      console.log(error)
      console.log(`fetch失败：${url}，正在尝试重新连接...`)
      attempt --
    }
  }
  console.log(`fetch失败：${url}`)
  if(post_value !== undefined){
    console.log("以下信息未能给到游戏端")
    console.log(post_value)
  }
  return undefined
  
}

export class Dialogue {

  constructor(
	  private settings: SharedState,
    private openai:AsyncOpenAI|undefined = undefined,
    private openai_mini:AsyncOpenAI|undefined = undefined,
    private mcpServer_Main:MCPServerStreamableHttp|undefined = undefined,
    private mcpServer_World:MCPServerStreamableHttp|undefined = undefined,
    private mcpServer_NPC:MCPServerStreamableHttp|undefined = undefined,
    private mcpServer_tiny:MCPServerStreamableHttp|undefined = undefined,
    private agent:Agent|undefined = undefined,
    private agent_mini:Agent|undefined = undefined,
    private agent_NPC:Agent|undefined = undefined, //暂时没用，因为和NPC对话的模型与正常指令模式的模型是一样的
    private agent_tiny:Agent|undefined = undefined,
    private stream = true,
    private is_change_world = false
  ){
    this.openai = new AsyncOpenAI(
      {
          apiKey: this.settings.apikey,
          baseURL: this.settings.baseurl,
          dangerouslyAllowBrowser: true
      }
    )

    this.openai_mini = new AsyncOpenAI(
    {
        apiKey: this.settings.mini_model_apikey,
        baseURL: this.settings.mini_model_baseurl,
        dangerouslyAllowBrowser: true
    }
    )

    this.mcpServer_Main = new MCPServerStreamableHttp({
      url: `http://${this.settings.MCP_Server}:${this.settings.port}/mcp`,
      name: '游戏主系统',
    })


    this.mcpServer_NPC = new MCPServerStreamableHttp({
      url: `http://${this.settings.MCP_Server}:${this.settings.port}/NPCMCP`,
      name: 'NPC系统',
    })

    this.mcpServer_World = new MCPServerStreamableHttp({
      url: `http://${this.settings.MCP_Server}:${this.settings.port}/WorldMCP`,
      name: '世界观系统',
    })

    this.mcpServer_tiny = new MCPServerStreamableHttp({
      url: `http://${this.settings.MCP_Server}:${this.settings.port}/TinyMCP`,
      name: '小模型MCP',
    })

    setTracingDisabled(true)
    setDefaultOpenAIClient(this.openai)
    setOpenAIAPI('chat_completions')
    // this.mcpServer_Main.connect()
    // this.mcpServer_NPC.connect()
    // this.mcpServer_tiny.connect()
  }

  private getLastNHistory(messages: Message[], n: number): Message[] {
    const history: Message[] = [];
    let i = messages.length - 1;

    // 从后往前遍历消息数组
    while (i >= 0 && history.length < n) {
      const currentMessage = messages[i];
      if(currentMessage === undefined)continue
      // 跳过system消息一定在最后，不用管……
      history.push(currentMessage);
      i--;
    }

    return history.reverse();
  }
  // 通用的和AI交互的函数 NPC单独开一个函数
  public async chat_to_AI(ipt: string,type:string,initialize_Prompt:boolean = false,mcpServer:MCPServerStreamableHttp|undefined=undefined,action:string|undefined = undefined, result:string|undefined = undefined){
    try {
      const res:AgentInputItem[]=[];
      (await this.buildPrompt(ipt,type,initialize_Prompt,action,result)).forEach(value => {
        if(value.role == "system"){
          const s:SystemMessageItem = {role:"system",content:value.content};
          res.push(s)
        }else if(value.role == "user"){
          const s:UserMessageItem = {role:"user",content:value.content};
          res.push(s);
        }else{
          const s:AssistantMessageItem={role:"assistant",status:"completed",content:[{type:"output_text",text:value.content}]};
          res.push(s);
        }
      })

      if(type == 'End'){
        // 结局函数开始
        this.agent = new Agent({
          name: 'Agent',
          instructions:
            '你不再是一个LLM Assistant，而是一个智能的文字冒险游戏系统，现在游戏结束，请仿照《辐射》系列的风格，为每个世界和NPC提供结局叙述。（信息不足的NPC可以忽略）',
          mcpServers: [],
          model: this.settings.modelName
        })
        const res_msg = await this.get_LLM_result(this.agent,res);
        this.settings.display_history.push(res_msg??"...")
        if(this.settings.img_generation){
          let txt = `现在游戏结束，结局如下：\n${res_msg}`.trim()
          const s:AssistantMessageItem={role:"assistant",status:"completed",content:[{type:"output_text",text:txt}]};
          // res.push(s)
          const prompt_for_img = await this.get_prompt_for_img([s])
          if(prompt_for_img != undefined && prompt_for_img.trim().length > 5){
            console.log(`触发文生图! Prompt: ${prompt_for_img}`)
            const res_img = await this.get_img(prompt_for_img)
            this.settings.display_history.push(res_img)
          }
        }
        // 结局函数结束
      } else
      {
        if(mcpServer===undefined){
          return
        }

        const mcpServers:MCPServerStreamableHttp[] = []
        let attempt = 0
        let with_mcp = false
        while(attempt<=3){
          try{
            await mcpServer.connect()
            mcpServers.push(mcpServer)
            console.log('链接MCP完成')
            with_mcp = true
            break
          }
          catch (error) {
            attempt++
          }
        }

        this.agent = new Agent({
          name: 'Agent',
          instructions:
            '你不再是一个LLM Assistant，而是一个智能的文字冒险游戏系统，现在请你智能地调用MCP中的函数。',
          mcpServers: mcpServers,
          model: this.settings.modelName
        })
        let res_msg = await this.get_LLM_result(this.agent,res);
        let res_Message = new Message("assistant",res_msg??"")
        const ipt_Message = new Message("user",ipt??"")
        if(with_mcp){
          await mcpServer.close()
        }
        if(type == 'player'){
          // if(!initialize_Prompt){
          //   this.settings.display_history.push(ipt)
          // }
          const dice_info_json = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/get_dice_info`,undefined,true)
          const dice_info = (dice_info_json.dice_info??"").length>0 ? `【${dice_info_json.dice_info}】` : ""
          this.settings.history.push(res_Message)
          this.settings.display_history.push(dice_info+(res_msg??"..."))
          
          // 想要文生图的情形：
          if(this.settings.img_generation){

            let txt = `对世界观产生的结果:\n${result}\n\n玩家视角下的场景:\n${res_msg}`.trim()

            if(initialize_Prompt) {
              txt = `现在，游戏初始化了\n`.trim() + txt
            } else {
              txt = `玩家行为:\n${action}\n`.trim()+ txt
            }

            const s:AssistantMessageItem={role:"assistant",status:"completed",content:[{type:"output_text",text:txt}]};
            // res.push(s)
            const prompt_for_img = await this.get_prompt_for_img([s])
            if(prompt_for_img != undefined && prompt_for_img.trim().length > 5){
              console.log(`触发文生图! Prompt: ${prompt_for_img}`)
              const res_img = await this.get_img(prompt_for_img)
              this.settings.display_history.push(res_img)
            }
          }
          return res_msg
        }else if(type == 'World'){
          // 将res_Message作为后续player的一个依据之一
          // if(!initialize_Prompt){
          //   this.settings.world_history.push(ipt_Message)
          // }

          const game_res = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/get_dice_info`,undefined,true)
          
          if((game_res.transition??"").length>0){
            res_msg += '\n **！玩家推进剧情**\n' + game_res.transition
          }
          res_Message = new Message("assistant",res_msg??"")
          this.settings.world_history.push(res_Message)
          return res_msg
        }
      }
    }catch(error){
      console.log(error)
    }
  }

  public async convert_broadcast_to_NPCs(ipt:string){
    if(ipt.length==0){
      return
    }
    try
    {
      const jsonData = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)
      if(jsonData.NPCs.length==0 && jsonData.player._partys.length==0){
        return
      }
      const sys_prompt:SystemMessageItem = {role:"system",content:defaultConfig.player_movement_to_npc_prompt};
      const ipt_player:UserMessageItem = {role:"user",content:ipt};
      const ipt_msgs:AgentInputItem[]=[ipt_player,sys_prompt];
      this.agent = new Agent({
        name: 'Agent',
        instructions:
          '你不再是一个LLM Assistant，而是一个文字冒险游戏中为各个NPC转述用户行为的智能系统。',
        model: this.settings.modelName
      })
      const res_msg = await this.get_LLM_result(this.agent,ipt_msgs);
      await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/broadcastPrompt`,{prompt:res_msg},false)
  } catch(error){
    console.log("为NPC广播行为失败")
  }
  }

  //指令模式
  public async Command_dialogue(ipt: string,initialize_Prompt:boolean = false) {
    await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/clean_dice_info`,undefined,false)
    const jsonData_before = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)
    const world_before = jsonData_before.current_world
    // 首先更新世界观
    const res_world = await this.chat_to_AI(ipt,"World",initialize_Prompt,this.mcpServer_World)
    const jsonData = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)
    const world_after = jsonData.current_world
    if(world_after != world_before){
      this.is_change_world = true
    }
    // 之后更新给到用户的输出
    const res_player = await this.chat_to_AI(ipt,"player",initialize_Prompt,this.mcpServer_Main,ipt,res_world)
    // 给到NPC
    await this.convert_broadcast_to_NPCs(res_player??"")

    // 是否结局
    if(jsonData.is_END){
      await this.chat_to_AI('',"End",false,undefined)
    } else {
      await this.NPCs_respond()
    }

    // 穿越世界后，需要刷新敌人以及
    if(this.is_change_world && !jsonData.is_END){
      await this.refresh_enemy()
      await this.summary_world()
    }

    this.is_change_world = false
  }

  public async set_player_profile(ipt: string){
    let res = ""
    if(this.settings.img_generation){
      res = await this.get_img(ipt)
    }
    if(res == ''){
      const profile_idx = Math.floor(Math.random() * (28)); //0~27内随便选
      res = img_dict.img_base64.get(`img_${profile_idx}_left`) ?? img_dict.img_base64.get(`img_0_left`)!
    }
    await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/setProfile`,{name:'self',profile:res},false)
  }

  private async get_LLM_result(agent: Agent<unknown, "text">, his){
    let attempt = 3
    while(attempt>0){
      try{
        let fullText = '';
        if(this.stream){
            const result = await run(agent, his,
            {stream:true});
            const stream = result.toTextStream({compatibleWithNodeStreams: true,})
            await new Promise((resolve, reject) => {
              stream.on('data', (chunk) => {
                fullText += chunk;
              });
              stream.on('end', resolve);
              stream.on('error', reject);
            });
          }else{
            const result = await run(agent, his);
            fullText = result.finalOutput??"";
          }
        return fullText;
      } catch(error){
        console.log(error)
        console.log('正在尝试重新连接agent并运行...')
        attempt --
      }
    }
    return ''
  }

  private async buildPrompt(ipt: string,type:string = 'player',initialize_Prompt:boolean = false,action:string|undefined = undefined, result:string|undefined = undefined) {
    const window_Map = new Map<string,number>(
      [
        ['player',this.settings.window_for_command],
        ['World',this.settings.window_for_WorldView],
        ['NPC',this.settings.window_for_NPC]
      ]
    )
    let prompt = ''
    if(type == 'player'){
      prompt = await this.build_Prompt_for_player(initialize_Prompt,action,result);
    } else if(type == 'End'){
      const jsonData = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)
      prompt = jsonData.ending_prompt
      return [new Message('system', prompt)]
    } else {
      prompt = await this.build_Prompt_for_world(initialize_Prompt);
    }

    if(type == 'player'){
      if(!initialize_Prompt){
          this.settings.history.push(new Message("user",`玩家执行了以下行为：\n${action??""}\n这导致世界发生了以下变化：\n${result??""}`))
        } else {
          this.settings.history.push(new Message("user",`当前世界动态：\n${result??""}`))
        }
    } else if(type == 'World'){
      this.settings.world_history.push(new Message('user', ipt))
    }

    const res = type == 'player' ? [...this.settings.history]:[...this.settings.world_history]
    res.push(
        new Message('system', prompt)
    )
    return this.getLastNHistory(res,window_Map.get(type)??this.settings.window_for_command);
  }

  private async build_Prompt_for_player(initialize:boolean = false,action:string|undefined = undefined, result:string|undefined = undefined) {
      try {
        let res = defaultConfig.systemPrompt + '\n'
        const jsonData = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)
        const ego = jsonData.player.EGO
        if(! this.is_change_world){
          try{
            res += `**任务信息**:\n`
            res += `现在玩家的主线任务有：\n${jsonData.quest_prompt}\n`
            if (jsonData.quests.length>0) {
              res += `现在玩家的支线任务有：${jsonData.quest_prompt}\n`
            }
          } catch (error){
            console.log("获取任务状态失败：")
            console.log(error)
          }
          
          try{
            if (jsonData.NPCs.length > 0) {
              const npc_names:string[] = []
              jsonData.NPCs.forEach(x => npc_names.push(x.name))
              res += `**NPC信息**:\n`
              res += `当前已经生成了以下NPC：${npc_names}\n\n`
            }
          } catch (error){
            console.log("获取NPC信息失败：")
            console.log(error)
          }
          
          try{
            if (jsonData.player._partys.length > 0) {
              res += `**队友信息**:\n`
              res += `现在的玩家有以下队友：${jsonData.player._partys.map(p => p.name).join(",")}\n\n`
            }
          } catch (error){
            console.log("获取队友信息失败：")
            console.log(error)
          }

          try{
            let level = jsonData.player.level
            let CON = jsonData.player.CON
            let DEX = jsonData.player.DEX
            let INT = jsonData.player.INT
            const gold = jsonData.player.gold
            let denominator = 1

            
            jsonData.player._partys.forEach(x => {
              //hp += x.hp;
              level += x.level;
              CON += x.CON;
              DEX += x.DEX;
              INT += x.INT;
              denominator += 1;
            });

          //hp = Math.ceil(hp/denominator*100)/100;
          level = Math.ceil(level/denominator*100)/100;
          CON = Math.ceil(CON/denominator*100)/100;
          DEX = Math.ceil(DEX/denominator*100)/100;
          INT = Math.ceil(INT/denominator*100)/100;

          res += `\n**玩家队伍状态**:\n`
          res += `平均等级：${level}\n平均体质：${CON}\n平均感知：${DEX}\n平均智力：${INT}\n金钱：${gold}\n\n`
          } catch (error){
            console.log("获取玩家队伍状态失败：")
            console.log(error)
          }

          try{
            if(jsonData.player._skills.length>0)
            {
              res += `**技能信息**:\n`
              res += `现在玩家有以下技能：`
              jsonData.player._skills.forEach((s: { name: string; description: string; dependent: string; })=>{
                res+=s.name+','
              });
              res = res.slice(0,res.length-1)+"\n\n"
            }
            if(jsonData.player._partys.length>0){
              res += `队友技能信息：\n`
            }
            for(let i=0;i<jsonData.player._partys.length;i++){
              res += jsonData.player._partys[i].name + ":"
              for (const s of jsonData.player._partys[i]._skills) {
                res += s.name + ','
              }
              res = res.slice(0,res.length-1)+"\n\n"
            }
          } catch (error){
            console.log("获取技能信息失败：")
            console.log(error)
          }
          try{
            res += `**世界观信息**:\n`
            res += `现在玩家位于的世界的世界观如下：\n${jsonData.current_base_worldview} \n 有以下事件：\n${jsonData.dynamic_prompt}\n`

            if(jsonData.summaryLogs.length>0){
              res += `**重要历史信息**：\n${Array.from(jsonData.summaryLogs)}\n`
            }
          } catch (error){
            console.log("获取世界观信息失败：")
            console.log(error)
          }

          if(initialize){
            res += defaultConfig.initialize_prompt_player+'\n'
          }
        }

        const dice_info_json = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/get_dice_info`,undefined,true)
        if((dice_info_json.transition??"").length>0){
          res += defaultConfig.player_world_transition_prompt+'\n'
        }
        
        try{
          if(jsonData.special_prompt_player.length>0){
            res += "\n"
            res += jsonData.special_prompt_player
          }
        } catch (error){
          console.log("获取特殊技能信息失败")
          console.log(error)
        }

        if(action != undefined && result != undefined){
          try{
            res += defaultConfig.player_from_world_prompt+'\n'
            if (ego >= defaultConfig.Ego_threshold_LESS) {
              res += "\n\n"+defaultConfig.Prompt_with_Ego
            } else if (ego >= defaultConfig.Ego_threshold_danger) {
              res += "\n\n"+defaultConfig.Prompt_with_Less_Ego
            } else {
              res += "\n\n"+defaultConfig.Prompt_without_Ego
            }
          } catch (error){
            console.log("获取自我值信息失败：")
            console.log(error)
          }
        }
        return res
      } catch (error) {
        console.error(error)
        return ""
      }
  }

  private async build_Prompt_for_world(initialize: boolean) {
    try {
      let res = defaultConfig.world_prompt + '\n'
      const jsonData = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)
      
      if(jsonData.summaryLogs.length>0){
        res += `**重要历史信息**：\n${Array.from(jsonData.summaryLogs)}\n`
      }

      try{
        res += `**世界观信息**:\n`
        res += `现在玩家位于的世界的世界观如下：\n${jsonData.current_base_worldview}`

      } catch (error){
        console.log("获取世界观信息失败：")
        console.log(error)
      }
      
      try{
        res += `**任务信息**:\n`
        res += `现在玩家的主线任务有：${jsonData.quest_prompt}\n`
        if (jsonData.quests.length>0) {
          res += `现在玩家的支线任务有：${jsonData.quests}\n`
        }
      } catch (error){
        console.log("获取任务状态失败：")
        console.log(error)
      }

      try{
        res += jsonData.NPC_prompt+'\n'
      } catch (error){
        console.log("获取潜在的NPC信息失败：")
        console.log(error)
      }

      try{
        if (jsonData.NPCs.length > 0) {
          const npc_names:string[] = []
          jsonData.NPCs.forEach(x => npc_names.push(x.name))
          res += `**NPC信息**:\n`
          res += `当前已经生成了以下NPC：${npc_names.join(",")}\n`
        }
          if (jsonData.player._partys.length > 0) {
            res += `现在的玩家有以下队友（也是生成的NPC）：${jsonData.player._partys.map(p => p.name).join(",")}\n`
          }
      } catch (error){
        console.log("获取NPC信息失败：")
        console.log(error)
      }

      try{
        let level = jsonData.player.level
        let CON = jsonData.player.CON
        let DEX = jsonData.player.DEX
        let INT = jsonData.player.INT
        const gold = jsonData.player.gold
        let denominator = 1

        
        jsonData.player._partys.forEach(x => {
          //hp += x.hp;
          level += x.level;
          CON += x.CON;
          DEX += x.DEX;
          INT += x.INT;
          denominator += 1;
        });

      //hp = Math.ceil(hp/denominator*100)/100;
      level = Math.ceil(level/denominator*100)/100;
      CON = Math.ceil(CON/denominator*100)/100;
      DEX = Math.ceil(DEX/denominator*100)/100;
      INT = Math.ceil(INT/denominator*100)/100;

      res += `\n**玩家队伍状态**:\n`
      res += `平均等级：${level}\n平均体质：${CON}\n平均感知：${DEX}\n平均智力：${INT}\n金钱：${gold}\n\n`
      } catch (error){
        console.log("获取玩家队伍状态失败：")
        console.log(error)
      }

      try{
        if(jsonData.player._skills.length>0)
        {
          res += `**技能信息**:\n`
          res += `现在玩家有以下技能：`
          jsonData.player._skills.forEach((s: { name: string; description: string; dependent: string; })=>{
            res+=s.name+','
          });
          res = res.slice(0,res.length-1)+"\n\n"
        }
        if(jsonData.player._partys.length>0){
          res += `队友技能信息：\n`
        }
        for(let i=0;i<jsonData.player._partys.length;i++){
          res += jsonData.player._partys[i].name + ":"
          for (const s of jsonData.player._partys[i]._skills) {
            res += s.name + ','
          }
          res = res.slice(0,res.length-1)+"\n\n"
        }
      } catch (error){
        console.log("获取技能信息失败：")
        console.log(error)
      }

      try{
          if(jsonData.special_prompt_world.length>0){
            res += "\n"
            res += jsonData.special_prompt_world
          }
        } catch (error){
          console.log("获取特殊技能信息失败")
          console.log(error)
        }
        if(initialize){
          res += defaultConfig.initialize_prompt_player+'\n'
        }

      if(initialize){
        res+=defaultConfig.initialize_Prompt+"\n"
      }

      res += defaultConfig.world_output_prompt
      return res
    } catch (error) {
      console.error(error)
      return ""
    }
  }

  private async build_Prompt_for_refresh_enemy() {
    try {
      let res = defaultConfig.world_prompt + '\n'
      const jsonData = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)
      try{
        res += `**世界观信息**:\n`
        res += `现在玩家位于的世界的世界观如下：\n${jsonData.current_base_worldview}`
      } catch (error){
        console.log("获取世界观信息失败：")
        console.log(error)
      }
      
      try{
        res += `**任务信息**:\n`
        res += `现在玩家的主线任务有：${jsonData.quest_prompt}\n`
        if (jsonData.quests.length>0) {
          res += `现在玩家的支线任务有：${jsonData.quests}\n`
        }
      } catch (error){
        console.log("获取任务状态失败：")
        console.log(error)
      }

      try{
        let level = jsonData.player.level
        let CON = jsonData.player.CON
        let DEX = jsonData.player.DEX
        let INT = jsonData.player.INT
        const gold = jsonData.player.gold
        let denominator = 1

        
        jsonData.player._partys.forEach(x => {
          //hp += x.hp;
          level += x.level;
          CON += x.CON;
          DEX += x.DEX;
          INT += x.INT;
          denominator += 1;
        });

      //hp = Math.ceil(hp/denominator*100)/100;
      level = Math.ceil(level/denominator*100)/100;
      CON = Math.ceil(CON/denominator*100)/100;
      DEX = Math.ceil(DEX/denominator*100)/100;
      INT = Math.ceil(INT/denominator*100)/100;

      res += `\n**玩家队伍状态**:\n`
      res += `平均等级：${level}\n平均体质：${CON}\n平均感知：${DEX}\n平均智力：${INT}\n金钱：${gold}\n\n`
      } catch (error){
        console.log("获取玩家队伍状态失败：")
        console.log(error)
      }

      res += defaultConfig.prompt_for_refresh_enemy

      if((jsonData.enemy_prompt ?? "").length>0){
          res += `\n${jsonData.enemy_prompt}`
        }

      return res
    } catch (error) {
      console.error(error)
      return ""
    }
  }

  //对话相关
  public async public_talk(ipt:string){
    try {
      // 公共喊话
      const jsonData = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)
      const npcs:string[] = [];
      for(const npc of jsonData.player._partys){
        npcs.push(npc.name)
      }
      for(const npc of jsonData.NPCs){
        npcs.push(npc.name)
      }
      if(npcs.length>0){
        this.settings.display_history.push(`${jsonData.player.name}:${ipt}`)
        const npcPromises = npcs.map(npc => this.Talk_To_NPC(npc,ipt));
        const results = await Promise.all(npcPromises);

        // 加入历史
        for(const npc of npcs) {
          await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/addPrompt`,{name:npc,speaker:jsonData.player.name, message:ipt, mode: "public"},false)
          await this.NPCs_broadcast(npc,npcs,results)

        }
        // Betrayal处理 不考虑“连锁倒戈”行为
        // let still_need_respond = await this.check_battle();
        // let maxixmum_iteration = 3
        // while(still_need_respond && maxixmum_iteration>=0){
        //   still_need_respond = await this.check_battle();
        //   maxixmum_iteration -= 1
        // }
      }
    }catch(error){
      console.log(`公共聊天出错！${error}`)
    }
  }

  public async private_talk(npc:string,ipt:string){
    try{
      // 私聊
      const result = await this.Talk_To_NPC(npc,ipt,'private')

      const jsonData = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)

      // 首先加入历史
      await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/addPrompt`,{name:npc,speaker:jsonData.player.name, message:ipt, mode: "private"},false)
      await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/addPrompt`,{name:npc,speaker:npc, message:result, mode: "private"},false)
      return result
    }catch(error){
      console.log(`私人聊天出错！${error}`)
      return null
    }
  }

  private async NPCs_broadcast(npc:string,npcs:string[],results:string[]){
    try{
      let my_response = ""
      if(npcs.length != results.length) return
      for (let idx=0;idx<npcs.length;idx++){
        if((results[idx] ?? "").length == 0) {
          continue
        }
        const responser = npcs[idx]
        if(responser == npc){
          my_response = results?.[idx] ?? ""
        }else{
          await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/addPrompt`,{name:npc,speaker:responser, message:results[idx], mode: "public"},false)
          // if(!npc_result.ok){
          //   console.log(`失败：为${npc}加入${responser}对话历史`)
          // }
        }
      }
      //最后将自己的回复加入作为assistance
      if(my_response.length>0){
        await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/addPrompt`,{name:npc,speaker:npc, message:my_response, mode: "public"},false)
        this.settings.display_history.push(`<NPC_respond>${npc}:${my_response}</NPC_respond>`)
      }
      
    }catch(error){
      console.log(`广播出错！${error}`)
    }
  }

  private async NPCs_respond(){
    // 各个NPC对于玩家行为的回复
    const jsonData = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)
    const npcs:string[] = [];
    for(const npc of jsonData.player._partys){
      npcs.push(npc.name)
    }
    for(const npc of jsonData.NPCs){
      npcs.push(npc.name)
    }
    if(npcs.length>0){
      const npcPromises = npcs.map(npc => this.Talk_To_NPC(npc,'','reaction'))
      const results = await Promise.all(npcPromises);
      // 将npc的话广播给其他npc
      for (const npc of npcs) {
        await this.NPCs_broadcast(npc,npcs,results)
      }
    }
  }

  public async get_history(npc:string,mode:string,ipt:string,is_decide_to_talk:boolean):Promise<AgentInputItem[]>{

    try{
      const jsonData = await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/get_NPC`,{name:npc},true)
      const messages: any[] = [];
      const s:UserMessageItem = {role:"user",content:ipt};
      const previous = jsonData.previous_prompt
      const current = jsonData.current_prompt
      const mode_prompt_map = new Map<string,string>(
        [
          ['public','你正在参与公共聊天，所有玩家和NPC都能看到你的发言。请只回复你的发言信息，不要包含身体语言/表情变化等其他信息。请根据对话上下文以及MCP中提供的工具决定回应以及行动。'],
          ['private','你正在与玩家进行私人对话，只有你们能看见这些消息。请只回复你的发言信息，不要包含身体语言/表情变化等其他信息。请根据对话上下文以及MCP中提供的工具决定回应以及行动。'],
          ['reaction','你刚刚观察到玩家的行动，请根据你的角色性格和当前情境，自然地做出反应。请只回复你的发言信息，不要包含身体语言/表情变化等其他信息。你可以使用MCP中提供的工具来执行相应的动作。']
        ]
      )

      const context_prefix_map = new Map<string,string>(
        [
          ['public','【公聊】'],
          ['private','【私聊】'],
          ['action','']
        ]
      )
      
      // decidde to talk单独做一个逻辑
      if(is_decide_to_talk){
        let basePrompt = `# 角色信息
${jsonData.character_design}

# 重要记忆（按相关度排序）
${previous}
`.trim();
        if(ipt.length>0){
          messages.push(s); //为空时代表处理“其他行为后是否有连锁反应”
          basePrompt += defaultConfig.DECIDE_TO_TALK_dialogue_prompt
        } else {
          basePrompt += defaultConfig.DECIDE_TO_TALK_prompt
          basePrompt += `# 当前事件
${current ?? ""}`.trim();
        }
        messages.push({ role: "system", content: basePrompt })
        return messages
      }



      let basePrompt = `# 角色信息
${jsonData.character_design}

# 重要记忆（按相关度排序）
${previous}

# 当前情境
${current ?? ""}`.trim();
// 获取相关对话历史
const relevantHistory = jsonData._conversationHistory;
      
      // 转换为OpenAI消息格式

      const user_input: string[] = []
      // 添加历史消息，标记上下文
      if(relevantHistory.length>0){
          relevantHistory.forEach(msg => {
              if(msg.message.length>0){              
                const contextPrefix = context_prefix_map.get(msg.context)??''
                if(msg.isRespond){
                    if(user_input.length>0){
                        messages.push({role: "user",content: user_input.join("\n")})
                        user_input.length=0;
                    }
                    messages.push({role: "assistant",content: `${msg.message}`})
                }else{
                  if(msg.context == "action"){
                    user_input.push(`${msg.message}`);
                  } else {
                      user_input.push(`${contextPrefix}【${msg.speaker}】: ${msg.message}`);
                  }
                }
            }
          });
      }
      if(user_input.length>0){
          messages.push({role: "user",content: user_input.join("\n")})
          user_input.length=0;
      }

      if(ipt.length>0){
        messages.push(s); //为空时代表处理“其他行为后是否有连锁反应”
      }

      basePrompt += `
请你在决定回复的同时，智能地判断是否要调用以下函数：
- \`add_character_design\` 更改自身人设
- \`Betrayal\` 背叛玩家并发起攻击
- \`add_to_potential_member\` 成为玩家可以招募的队友
- \`summary_to_Player\` NPC给出的关键信息同步到世界观中（比如NPC透露了“城东有地下商贩”，那么世界观中需要更新这一信息，避免NPC和玩家行动的AI信息不一致）
**请注意，不要称呼玩家为“玩家”，这样会破坏沉浸感，请结合你的角色设定以及上下文，给玩家一个称呼（如“新兵”/“哥们”等）**`
        if(relevantHistory.filter(msg => msg.isRespond).length<=5 && jsonData.preset_dialogue.length>0){
  basePrompt += `\n`+`
# 对话示例
${jsonData.preset_dialogue.join('\n')}`.trim()
        }
        basePrompt += `\n# 对话规则
${mode_prompt_map.get(mode)??mode_prompt_map.get("public")}
**请注意，你的回复无须加入自己的名字**
❌错误示例：
小明:我希望你能够冷静下来
✅正确的回复:
我希望你能够冷静下来
`

      messages.push({ role: "system", content: basePrompt })
      if(messages.length > this.settings.window_for_NPC_Dialogue * 2){
        return messages.slice(-this.settings.window_for_NPC_Dialogue * 2)
      }

      return messages;
    }catch(error){
      console.log(error)
      return []
    }
  }

  public async Talk_To_NPC(name:string ,ipt:string, mode:string = "public"){
    try{
      const input_item:AgentInputItem[] = await this.get_history(name,mode,ipt,false)
      let is_talk:string = '回应'
      if(mode == "public" || mode == "reaction"){
        is_talk = await this.decide_to_talk(await this.get_history(name,mode,ipt,true),mode,name);
      }
      if(is_talk == '知晓'){
        await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/add_NPC_last_info`,{ name: name },false)
        return ""
      }else if(is_talk == '回应'){
        await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/add_NPC_last_info`,{ name: name },false)
        const jsonData = await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/get_NPC`,{name:name},true)
        if(!jsonData.should_public_response){
          return ""
        }
        try{

          const mcpServer_NPC = new MCPServerStreamableHttp({
            url: `http://${this.settings.MCP_Server}:${this.settings.port}/NPCMCP`,
            name: 'NPC系统',
          })
          const mcpServers:MCPServerStreamableHttp[] = []
          let attempt = 0
          let with_mcp = false
          while(attempt<=3){
            try{
              await mcpServer_NPC.connect()
              mcpServers.push(mcpServer_NPC)
              console.log('链接NPC MCP完成')
              with_mcp = true
              break
            }
            catch (error) {
              attempt++
            }
          }
          const agent_npc = new Agent({
            name: 'Agent',
            instructions:
              '你不再是一个LLM Assistant，而是一个智能的文字冒险游戏中的NPC。',
            mcpServers: mcpServers,
            model: this.settings.modelName
          })
          const res_msg =await this.get_LLM_result(agent_npc,input_item);
          if(with_mcp){
            mcpServer_NPC.close()
          }
          await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/add_NPC_last_info`,{ name: name },false)
          return res_msg
        }
        catch(error){
          console.log(error)
          return ""
        }
      }else{
        return ""
      }
    }catch(error){
      console.log(`对话出错！${error}`)
      return ""
    }
  }

  private async decide_to_talk(his:AgentInputItem[],mode:string,name:string){
    try{
      const mcpServers:MCPServerStreamableHttp[] = []
      const mcpServer_NPC = new MCPServerStreamableHttp({
            url: `http://${this.settings.MCP_Server}:${this.settings.port}/NPCMCP_memory`,
            name: 'NPC长期记忆更新系统',
          })
      let attempt = 0
      let with_mcp = false
      while(attempt<=3){
        try{
          await mcpServer_NPC.connect()
          mcpServers.push(mcpServer_NPC)
          console.log('链接NPC MCP for memory完成')
          with_mcp = true
          break
        }
        catch (error) {
          attempt++
        }
      }
      const agent_npc = new Agent({
        name: 'Agent',
        instructions:
          '你不再是一个LLM Assistant，而是一个智能的文字冒险游戏中的NPC。',
        mcpServers: mcpServers,
        model: this.settings.modelName
      })
      const res_msg =await this.get_LLM_result(agent_npc,his);
      await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/add_NPC_last_info`,{ name: name },false)
      if(with_mcp){
        await mcpServer_NPC.close()
      }
      return res_msg
    }
    catch(error){
      console.log(error)
      return ""
    }
  }

  //图像
  private async get_img(prompt:string){
    const res = await textToImage(this.settings, prompt,500,500)
    return res
  }

  private async get_prompt_for_img(his:AgentInputItem[]){
    const DECIDE_TO_img:SystemMessageItem = {role:"system",content:defaultConfig.DECIDE_TO_img_prompt}
    his.push(DECIDE_TO_img)
    this.agent_mini = new Agent({
      name: 'Agent',
      instructions:
      '你不再是一个LLM Assistant，而是一个游戏场景分析代理。',
      model: this.settings.mini_model
    })
    const res_msg =await this.get_LLM_result(this.agent_mini,his);
    if(res_msg.length > 0){
      return res_msg
    }else{
      return ''
    }
  }

  private async NPC_profiles(name:string, character_design:string){
    try {
      console.log('开始设置头像')
      const new_profile = await this.set_profile(character_design)
      await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/setProfile`,{ name: name, profile: new_profile },false)
  } catch (error) {
      console.log(`为 ${name} 设置头像时发生错误：${error}`)
  }
  }

  public async set_NPC_profile(){
    try{
      const jsonData = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)
      // NPC 不考虑一次多个NPC没头像造成此处耗费大量时间的场景
      // 不能使用Promise.all，因为文生图有rate limit
      for(const npc of jsonData.NPCs){
        if(npc.profile==""){
          await this.NPC_profiles(npc.name,npc.character_design)
        }
      }
    }catch(error){
      console.log(`设置头像失败！${error}`)
    }
  }

  public async set_profile(character_design:string){
    try{
      if(this.settings.img_generation){
        const given_prompt = await this.get_profile_img_prompt(character_design) ?? ""
        if(given_prompt != undefined && given_prompt.trim().length > 5){
          console.log(`触发文生图! Prompt: ${given_prompt}`)
          const res_img = await this.get_img(given_prompt)
          console.log(res_img.length)
          if(res_img.length>0){
            return res_img
            }
          }
        }
      const profile_idx = Math.floor(Math.random() * (28)); //0~27内随便选
      return img_dict.img_base64.get(`img_${profile_idx}_left`) ?? img_dict.img_base64.get(`img_0_left`)!
    }catch(error){
      console.log(`设置形象出错！${error}`)
      return ""
    }
  }

  public async refresh_enemy(){
    try{
      if(this.mcpServer_tiny === undefined) return
      const his:AgentInputItem[] = []
      this.getLastNHistory(this.settings.history,this.settings.window_for_command).forEach(value => {
        if(value.role == "system"){
          const s:SystemMessageItem = {role:"system",content:value.content};
          his.push(s)
        }else if(value.role == "user"){
          const s:UserMessageItem = {role:"user",content:value.content};
          his.push(s);
        }else{
          const s:AssistantMessageItem={role:"assistant",status:"completed",content:[{type:"output_text",text:value.content}]};
          his.push(s);
        }
      })
      const refresh_enemy:SystemMessageItem = {role:"system",content:await this.build_Prompt_for_refresh_enemy()}
      his.push(refresh_enemy)

      const mcpServers:MCPServerStreamableHttp[] = []
      let attempt = 0
      let with_mcp = false
      while(attempt<=3){
        try{
          await this.mcpServer_tiny.connect()
          mcpServers.push(this.mcpServer_tiny)
          console.log('链接Tiny MCP完成')
          with_mcp = true
          break
        }
        catch (error) {
          attempt++
        }
      }
      if(with_mcp){
        this.agent_mini = new Agent({
        name: 'Agent',
        instructions:
        '你不再是一个LLM Assistant，而是一个游戏场景分析代理。',
        model: this.settings.mini_model,
        mcpServers: mcpServers
        })
        await this.get_LLM_result(this.agent_mini,his); //输出无意义
        let use_img_generation = false
        await this.mcpServer_tiny.close()
        if(this.settings.img_generation){
          his.pop()
          use_img_generation = true
          try{
            await this.profile_enemy(his)
          }catch(error){
            console.log("敌人文生图失败！")
            use_img_generation = false
          }
        }

        if(!use_img_generation){
          await this.set_enemy_profile_random()
        }
      }
    }catch(error){
      console.log(`刷新敌人出错！${error}`)
    }
  }

  public async summary_world(){
    try{
      const his:AgentInputItem[] = []
      // 加入上个世界的世界观
      const jsonData = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)
      const last_world_prompt: UserMessageItem = {role:"user",content:jsonData.last_world_prompt}
      his.push(last_world_prompt)
      const s:SystemMessageItem = {role:"system",content:defaultConfig.compress_prompt}
      his.push(s)

      this.agent_mini = new Agent({
      name: 'Agent',
      instructions:
      '你不再是一个LLM Assistant，而是一个游戏世界观上下文总结的专家。',
      model: this.settings.mini_model,
      mcpServers: []
      })
      const res = await this.get_LLM_result(this.agent_mini,his);
      // 在Server端更新上下文
      await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/addSummary`,{summary:res},false)
    }catch(error){
      console.log(`总结上下文错误！${error}`)
    }
  }

  private async profile_enemy(his:AgentInputItem[]){
    const type_dict = new Map([['regular','杂鱼'],['elite','精英'],['badass','传奇']])
    const painters :Promise<string>[] = []
    const enemy_name:string[] = []
    const jsonData = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)
    const enemys = jsonData.enemy
    for(const enemy of enemys){
      const prompt = defaultConfig.Img_prompt_for_enemy + `\n现在请你为${type_dict.get(enemy.type) ?? "精英"}敌人：${enemy.name}设计提示词`
      const DECIDE_TO_img:SystemMessageItem = {role:"system",content:prompt}
      this.agent_mini = new Agent({
        name: 'Agent',
        instructions:
        '你不再是一个LLM Assistant，而是一个游戏场景分析代理。',
        model: this.settings.mini_model
      })
      his.push(DECIDE_TO_img)
      const res_msg = this.get_LLM_result(this.agent_mini,his);
      painters.push(res_msg)
      enemy_name.push(enemy.name)
    }
    const all_prompts = await Promise.all(painters)
    // 不能使用Promise.all，因为文生图有rate limit
    const workers:Promise<string>[] = []
    for(let i=0;i<enemy_name.length;i++){
      const given_prompt = all_prompts[i]
      if(given_prompt != undefined && given_prompt.trim().length > 5){
          console.log(`触发文生图! Prompt: ${given_prompt}`)
          let res = await this.get_img(given_prompt)
          if(res == ''){
            const profile_idx = Math.floor(Math.random() * (28)); //0~27内随便选
            res = img_dict.img_base64.get(`img_${profile_idx}_left`) ?? img_dict.img_base64.get(`img_0_left`)!
          }
          await this.set_enemy_profile(enemy_name[i]??"",res??"")
      }
    }
  }

  private async set_enemy_profile_random(){
    const jsonData = await try_to_fet("GET",`http://${this.settings.MCP_Server}:${this.settings.port}/game/status`,undefined,true)
    const enemys = jsonData.enemy
    for(const enemy of enemys){
      const profile_idx = Math.floor(Math.random() * (28)); //0~27内随便选
      const img = img_dict.img_base64.get(`img_${profile_idx}_left`) ?? img_dict.img_base64.get(`img_0_left`)!
      await this.set_enemy_profile(enemy.name,img)
    }
  }

  private async set_enemy_profile(name:string, profile:string){
    await try_to_fet("POST",`http://${this.settings.MCP_Server}:${this.settings.port}/game/setEnemyProfile`,{name:name,profile:profile},false)
  }

  private async get_profile_img_prompt(character_design: string){
    if(this.mcpServer_tiny === undefined)return
    let Img_prompt = defaultConfig.Img_prompt_for_profile
    Img_prompt += `\n 人物设定如下：\n${character_design}`
    const DECIDE_TO_img:SystemMessageItem = {role:"system",content:Img_prompt}
    const his = [DECIDE_TO_img]
    this.agent_mini = new Agent({
      name: 'Agent',
      instructions:
      '你不再是一个LLM Assistant，而是一个游戏场景分析代理。',
      model: this.settings.mini_model
    })
    const res_msg =await this.get_LLM_result(this.agent_mini,his);
    if(res_msg.length > 0){
      return res_msg
    }else{
      return ''
    }
  }
}
