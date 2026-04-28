import * as fs from 'fs';
import * as path from 'path';

export interface AICallLog {
  call_id: string;
  agent_type: string;        // World / player / NPC / mini 等
  request_start_time: string;
  response_received_time: string;
  duration_ms: number;
  input_messages: any[];     // 完整输入（记忆）
  output_raw: any;           // 原始JSON格式output
  output_text: string;       // 解析后的文本
}

export class Logger {
  private log_dir: string;
  private session_log_path: string;
  private call_count: number = 0;

  constructor(log_dir: string = './logs') {
    this.log_dir = log_dir;
    if (!fs.existsSync(this.log_dir)) {
      fs.mkdirSync(this.log_dir, { recursive: true });
    }
    const now = new Date();
    const timestamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    this.session_log_path = path.join(this.log_dir, `session_${timestamp}.jsonl`);
    console.log(`[Logger] 日志文件：${this.session_log_path}`);
  }

  public log_ai_call(log: AICallLog): void {
    this.call_count++;
    const line = JSON.stringify(log) + '\n';
    fs.appendFileSync(this.session_log_path, line, 'utf-8');
  }

  public get_session_log_path(): string {
    return this.session_log_path;
  }

  public get_call_count(): number {
    return this.call_count;
  }
}
