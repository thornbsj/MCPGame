/* CLI_MODE - SharedState 配置状态类 */

import Message from './Message';

export interface AppSettings {
  baseurl: string;
  apikey: string;
  modelName: string;
  temperature: number;
  enable_thinking: boolean;
  stream: boolean;

  mini_model_baseurl: string;
  mini_model_apikey: string;
  mini_model: string;
  mini_model_temperature: number;
  mini_model_enable_thinking: boolean;
  mini_model_stream: boolean;

  img_generation: boolean;
  async_dialogue: boolean;

  window_for_WorldView: string;
  window_for_command: string;
  window_for_NPC: string;
  window_for_NPC_Dialogue: string;

  MCP_Server: string;
  port: number;
}

export class SharedState {
  constructor(
    public baseurl: string = '',
    public apikey: string = '',
    public modelName: string = '',
    public temperature: number = 1,
    public enable_thinking: boolean = false,
    public stream: boolean = false,

    public mini_model_baseurl: string = '',
    public mini_model_apikey: string = '',
    public mini_model: string = '',
    public mini_model_temperature: number = 1,
    public mini_model_enable_thinking: boolean = false,
    public mini_model_stream: boolean = false,

    public img_generation: boolean = false,
    public async_dialogue: boolean = false,

    public MCP_Server: string = 'localhost',
    public port: number = 3000,

    public history: Message[] = [],
    public world_history: Message[] = [],
    public display_history: string[] = [],

    public window_for_WorldView: number = 6,
    public window_for_command: number = 4,
    public window_for_NPC: number = 4,
    public window_for_NPC_Dialogue: number = 4,
  ) {}

  static fromJson(json: AppSettings): SharedState {
    const s = new SharedState();
    s.baseurl = json.baseurl ?? '';
    s.apikey = json.apikey ?? '';
    s.modelName = json.modelName ?? '';
    s.temperature = json.temperature ?? 1;
    s.enable_thinking = json.enable_thinking ?? false;
    s.stream = json.stream ?? false;

    s.mini_model_baseurl = json.mini_model_baseurl ?? '';
    s.mini_model_apikey = json.mini_model_apikey ?? '';
    s.mini_model = json.mini_model ?? '';
    s.mini_model_temperature = json.mini_model_temperature ?? 1;
    s.mini_model_enable_thinking = json.mini_model_enable_thinking ?? false;
    s.mini_model_stream = json.mini_model_stream ?? false;

    s.img_generation = json.img_generation ?? false;
    s.async_dialogue = json.async_dialogue ?? false;

    s.MCP_Server = json.MCP_Server ?? 'localhost';
    s.port = json.port ?? 3000;

    s.window_for_WorldView = parseInt(json.window_for_WorldView) || 6;
    s.window_for_command = parseInt(json.window_for_command) || 4;
    s.window_for_NPC = parseInt(json.window_for_NPC) || 4;
    s.window_for_NPC_Dialogue = parseInt(json.window_for_NPC_Dialogue) || 4;

    return s;
  }
}
