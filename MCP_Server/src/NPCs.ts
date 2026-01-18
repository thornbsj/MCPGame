import { Player } from "./Player";
import { Skill } from "./Skill";
import { enemy } from "./enemy";
import { Character } from "./Character";
interface ConversationMessage {
    speaker: string;
    message: string;
    context: 'public' | 'private' | 'action';
    isRespond: boolean;
    timestamp: number;
}

export class NPC extends Character{
    constructor(
        public name:string,
        public hp: number, // 默认30 后续应当测试一下把这个数字调好
        public mp: number, // 默认10 后续测试
        public CON: number, //体质或力量；默认10，下同
        public DEX: number, //感知
        public INT: number, //智力
        public EGO: number, //自我 此处无用
        public morality:number, //道德 此处无用
        public level:number,//等级
        public exp:number,//经验值；满1000就进行升级操作
        public CombatAttribute:Skill | null,
        public profile:string,// base64像素人物
        public character_design: string,
        public preset_dialogue: string[],
        public hate:boolean=false,
        public potential_member = false,
        public summary_prompt = "", // 总结过的信息
        public previous_prompt = "", // NPC选择的要记住的重要信息
        public current_prompt:string="", // 下一个输入时要加入的“非AI生产的系统信息”（buildPrompt函数手动加的信息）
        protected _skills: Skill[] = [], //技能
        protected _items:Map<string, number>  = new Map<string, number>(), //道具
        protected _partys: Map<string,NPC> = new Map<string,NPC>(), //队友 此处无用
        protected _dependent_infos = new Map<string,number>(),
        protected _conversationHistory: ConversationMessage[] = [],
        protected should_public_response: boolean = true
    ){
        super(name,hp,mp,CON,DEX,INT,EGO,morality,level,exp,0,CombatAttribute,profile,_skills,_items,_dependent_infos);
    }

    //保存读取
    NPC_toJSON() {
        // 原有技能处理
        const skills: {
            name: string;
            description: string;
            dependent: string;
        }[] = [];
        this._skills.forEach(s => {
            skills.push(s.toJSON());
        });
        
        const conversationHistory = this._conversationHistory.map(msg => ({
            speaker: msg.speaker,
            message: msg.message,
            context: msg.context,
            isRespond:msg.isRespond,
            timestamp: msg.timestamp
        }));
        
        return {
            name: this.name,
            hp: this.hp,
            mp: this.mp,
            CON: this.CON,
            DEX: this.DEX,
            INT: this.INT,
            EGO: this.EGO,
            morality: this.morality,
            level: this.level,
            exp: this.exp,
            CombatAttribute: this.CombatAttribute ? {
                name: this.CombatAttribute.name,
                description: this.CombatAttribute.description,
                dependent: this.CombatAttribute.dependent
            } : null,
            profile: this.profile,
            _skills: [...skills],
            _items: Array.from(this._items.entries()),
            _dependent_infos: Array.from(this._dependent_infos.entries()),
            character_design: this.character_design,
            preset_dialogue: this.preset_dialogue,
            summary_prompt: this.summary_prompt,
            previous_prompt: this.previous_prompt,
            current_prompt: this.current_prompt,
            hate: this.hate,
            potential_member: this.potential_member,
            // 新增对话历史
            _conversationHistory: conversationHistory,
            should_public_response: this.should_public_response
        };
    }

    /**
     * 从JSON数据加载NPC状态
     * @param data 从文件加载的NPC数据
     */
     NPC_load(data: any) {
        // 加载基本属性
        this.name = data.name;
        this.hp = data.hp;
        this.mp = data.mp;
        this.CON = data.CON;
        this.DEX = data.DEX;
        this.INT = data.INT;
        this.EGO = data.EGO;
        this.morality = data.morality;
        this.level = data.level;
        this.exp = data.exp;
        
        // 加载战斗属性
        if (data.CombatAttribute === null) {
            this.CombatAttribute = null;
        } else {
            this.CombatAttribute = new Skill(
                data.CombatAttribute.name,
                data.CombatAttribute.description,
                data.CombatAttribute.dependent
            );
        }
        
        // 加载其他属性
        this.profile = data.profile;
        this.character_design = data.character_design;
        this.preset_dialogue = data.preset_dialogue
        this.summary_prompt = data.summary_prompt;
        this.previous_prompt= data.previous_prompt;
        this.current_prompt = data.current_prompt;
        this.hate = data.hate || false;
        this.potential_member = data.potential_member || false;
        
        // 加载技能
        this._skills = [];
        if (data._skills) {
            data._skills.forEach((s: { name: string; description: string; dependent: string; }) => {
                this._skills.push(new Skill(s.name, s.description, s.dependent));
            });
        }
        
        // 加载物品
        this._items = new Map();
        if (data._items) {
            this._items = new Map(data._items);
        }
        
        // 加载依赖信息
        this._dependent_infos = new Map();
        if (data._dependent_infos) {
            this._dependent_infos = new Map(data._dependent_infos);
        }
        
        // 加载对话历史
        this._conversationHistory = [];
        if (data._conversationHistory) {
            // 确保每个消息都有正确的结构
            this._conversationHistory = data._conversationHistory.map((msg: any) => ({
                speaker: msg.speaker || "",
                message: msg.message || "",
                context: msg.context || "public",
                isRespond: msg.isRespond || false,
                timestamp: msg.timestamp || Date.now(),
            }));
        }

        this.should_public_response = data.should_public_response ?? true
    }

    /**
     *给人物添加设定，当人物遇到某些问题时转换心态所用的。
     *@param new_info 新增的设定。
    */
    add_character_design(new_info:string){
        this.character_design += "\n"+new_info;
        this.preset_dialogue = []
    }

    convert_to_enemy(){
        const items:Map<string, string> = new Map<string, string>();
        let item_arr = [];
        this._items.forEach((_,k) => {
            try {
                item_arr = k.split("*#*#*");
                items.set(item_arr[0].replace("item-",""),item_arr[1]);
            } catch (error) {
                console.log(error);
            }
        })
        return new enemy(this.name,this.profile,"badass",this.hp,this.mp,this.CON,this.DEX,this.INT,this.level,this.CombatAttribute,items);
    }
    // 当NPC决定要和主角成为队友时
    add_to_potential_member(){
        this.potential_member=true;
    }

    /**
     * 背叛，要和主角为敌。
     */
    Betrayal(){
        this.hate=true;
    }
    
    /**
     * @param summary 对NPC在上一个世界的经历进行提炼摘要
     */
    summary(summary:string){
        this.summary_prompt += `${summary}\n`;
        this.current_prompt = "";
        this._conversationHistory = [];
    }

    /**
     * @param talk 是否开口说话
     * @returns 
     */
    decide_to_talk(talk:boolean){
        return talk;
    }

     /**
     * 添加对话消息
     * @param speaker 发言者名称
     * @param message 消息内容
     * @param context 对话上下文('public'或'private')
     */
      addConversationMessage(
        speaker: string, 
        message: string, 
        isRespond: boolean,
        context: 'public' | 'private' | 'action' = 'public', 
    ): void {
        this._conversationHistory.push({
            speaker,
            message,
            context,
            isRespond,
            timestamp: Date.now()
        });
    }

    add_last_situation(){
        this.addConversationMessage('',this.current_prompt,false,"action")
        this.current_prompt = ''
    }

    change_should_public_response(){
        this.should_public_response = !this.should_public_response
    }
    
    // 加入重要信息
    update_system_memory(memory_content:string,relevance_level:number){
        this.previous_prompt += `\n【${relevance_level}星】${memory_content}`
    }
}