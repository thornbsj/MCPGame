import defaultConfig from "./defaultconfig";

export interface WorldViewJson {
  name: string;
  baseLayer: string;
  dynamicLayer: string;
  stages: { [key: number]: GameStage };
  currentStageIndex:number;
  isFinal:boolean,
  transition:string,
  hasSpecial:boolean,
  enemy_prompt:string
}

export interface GameStage {
  quest_name:string, // 当前状态任务
  current_tone:string,// 当前世界观下的主要基调
  stage: number, // 当前阶段数
  limitation:string, // 该阶段的限制（让AI知道有哪些事情不能发生，否则会影响后续的阶段）
  NPCs:string, //可能会遇到的NPC，逗号分隔，还要用括号写一下这个人的身份（因为最终无论如何都会变为给到提示词的字符串，因此不作为数组了）
  result:string, //该阶段结束后的动态更新
  complete_condition:string //该阶段的结束条件，实际上的任务完成条件
}

export class WorldView {
  readonly name: string;

  // 分层存储结构
  private baseLayer: string;      // 基础设定（不可变）
  private dynamicLayer: string;   // 动态事件（可追加）

  // 游戏阶段系统
  private stages: Map<number,GameStage>; //阶段从1开始
  private currentStageIndex: number;


  public isFinal:boolean
  public transition:string
  private hasSpecial:boolean
  public enemy_prompt: string

  constructor(
    name: string,
    baseLayer: string,
    dynamicLayer:string="",
    stages: Map<number,GameStage>,
    currentStageIndex: number,
    isFinal: boolean, //是否是最后一个世界
    transition: string, //从一个世界转到另一个世界的提示词
    hasSpecial: boolean, //玩家是否有特殊能力（痛苦共鸣）
    enemy_prompt: string // 敌人
  ) {
    this.name = name;
    this.baseLayer = baseLayer;
    this.dynamicLayer = dynamicLayer;
    this.stages = stages,
    this.currentStageIndex = currentStageIndex,
    this.isFinal = isFinal,
    this.transition = transition
    this.hasSpecial = hasSpecial
    this.enemy_prompt = enemy_prompt
  }

  // ===== 核心方法：转换为LLM提示词 =====
  // 获取最近动态事件
  public getRecentDynamicEvents(): string {
    const events = this.dynamicLayer.split('\n').filter(e => e.trim() !== '');
    return events.length > 0 ? events.join('\n') : "暂无新动态";
  }

  public get_base_prompt(): string {
    const currentStage = this.stages.get(this.currentStageIndex) ?? this.stages.get(this.stages.size-1);
    return `## [世界: ${this.name}]\n` +
                 `### 基础设定\n${this.baseLayer}\n` +
                 `### 当前世界基调\n${currentStage?.current_tone}\n` +
                 `### 动态事件\n${this.getRecentDynamicEvents()}\n`;
  }
  
  public get_quest_prompt(): string {
    let prompt = ""
    const currentStage = this.stages.get(this.currentStageIndex);
    if (currentStage) {
      prompt += `## 当前主线任务\n${currentStage.quest_name}\n`;
      
      // 添加阶段限制
      if (currentStage.limitation && currentStage.limitation.trim() !== '') {
        prompt += `\n## ❌当前限制\n${currentStage.limitation}\n`;
      }

      if (currentStage.complete_condition && currentStage.complete_condition.trim() !== '') {
        prompt += `\n## ❗当前主线任务的完成条件：\n**只有当玩家满足了以下条件，才可以调用\`complete_main_quest\`函数，完成主线任务**${currentStage.complete_condition}\n`;
      }
    }

    return prompt
  }

  public get_special_world():string{
    if(this.hasSpecial){
      return defaultConfig.special_prompt
    } else{
      return ""
    }
  }

  public get_special_player():string{
    if(this.hasSpecial){
      return defaultConfig.special_prompt_player
    } else{
      return ""
    }
  }


  public NPC_prompt(): string{
    let prompt = ""
    const currentStage = this.stages.get(this.currentStageIndex);
    if(currentStage){
      prompt += `**当前情景下可以加入的NPC有：**\n${currentStage.NPCs} 注意这些NPC由逗号分隔，括号中表示的是其身份（调用add_NPC时只需要给名字，无须将身份也输入进add_NPC中），已经有的NPC无须再调用函数加入`
    }
    return prompt
  }

  public get_potienal_NPC(): string{
    return this.stages.get(this.currentStageIndex)?.NPCs ?? ""
  }

  public toPromptString(): string {
    
    // 构建基础提示模板
    let prompt = this.get_base_prompt()

    // 添加当前任务信息
    prompt += this.get_quest_prompt()
    
    return prompt;
  }

  // ===== 更新方法 =====
  public addDynamicEvent(event: string): void {
    this.dynamicLayer += `${event}\n`;
  }

  // 推进到下一个世界
  public isComplete(){
    return this.currentStageIndex > this.stages.size
  }
  // 主线任务完成，更新到下一个主线任务
  public advanceToNextStage() {
    const result_of_this_Stage = this.stages.get(this.currentStageIndex)?.result ?? ""
    let res = ''
    this.addDynamicEvent(result_of_this_Stage)
    this.currentStageIndex++;
    res += `**现在玩家完成了当前阶段的主线任务，获得了如下结果：**\n`
    res += result_of_this_Stage
    if(this.isComplete()){
      if(this.isFinal){
        res += `\n ** 现在玩家完成了当前阶段的主线任务，并且已经完成了该世界下所有的主线任务，现在推进剧情、进入结局部分，请参照下面的“过场”内容以及游戏结局以及之前的任务结果预设进行输出 **\n` //end单独写在GM.ts里
        res += `\n ### 最终过场\n${this.transition}\n`
      }else{
        res += `\n **现在玩家完成了当前阶段的主线任务，并且已经完成了该世界下所有的主线任务，现在推进剧情、穿越到下一个世界**\n`
        res += `\n ### 穿越世界的过场\n${this.transition}`

      }
    }else{
      const new_Stage = this.stages.get(this.currentStageIndex)
      res += `\n **现在推进剧情，请参照下面的更新内容以及之前的任务结果进行输出**`
      res += `\n ### 更新后的世界基调\n${new_Stage?.current_tone ?? ""}`
      res += `\n ### 更新后的主线任务\n${new_Stage?.quest_name ?? ""}`
      res += `\n ### 更新后的限制\n${new_Stage?.limitation ?? ""}`
    }
    return res
  }

  public toJson():WorldViewJson {

    const stagesObj: { [key: number]: GameStage } = {};
    this.stages.forEach((value, key) => {
      stagesObj[key] = value;
    });
    return {
      name: this.name,
      baseLayer: this.baseLayer,
      dynamicLayer: this.dynamicLayer,
      stages: stagesObj,
      currentStageIndex: this.currentStageIndex,
      isFinal:this.isFinal,
      transition:this.transition,
      hasSpecial:this.hasSpecial,
      enemy_prompt:this.enemy_prompt
    };
  }

  public static fromJson(json: WorldViewJson): WorldView {
    const stagesMap = new Map<number, GameStage>();
    Object.entries(json.stages).forEach(([key, value]) => {
      stagesMap.set(Number(key), value);
    });
    return new WorldView(
      json.name,
      json.baseLayer,
      json.dynamicLayer,
      stagesMap,
      json.currentStageIndex,
      json.isFinal,
      json.transition,
      json.hasSpecial,
      json.enemy_prompt ?? ""
    );
  }
}