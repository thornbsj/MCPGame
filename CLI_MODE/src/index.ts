/* CLI_MODE - 主入口
 *
 * 用法：
 *   npm run dev
 *
 * 配置：从同目录下的 app-settings.json 读取
 * 需要 MCP_Server 已在 app-settings.json 中配置的地址上运行
 */

import * as readline from 'readline';
import * as fs from 'fs';
import * as path from 'path';
import { SharedState, AppSettings } from './settings';
import { Dialogue } from './Dialogue';
import { Logger } from './Logger';

// ──────────────────────────────────────────────
// 颜色输出工具
// ──────────────────────────────────────────────
const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  magenta: '\x1b[35m',
  blue: '\x1b[34m',
  white: '\x1b[37m',
  gray: '\x1b[90m',
};

function print(msg: string, color: string = C.reset) {
  console.log(color + msg + C.reset);
}

function printSep() {
  console.log(C.gray + '─'.repeat(60) + C.reset);
}

function printHeader() {
  console.clear();
  printSep();
  print('  MCPGame CLI Mode', C.bold + C.cyan);
  print('  命令行开发验证模式', C.gray);
  printSep();
}

// ──────────────────────────────────────────────
// 渲染显示历史（去除 NPC_respond 标签等）
// ──────────────────────────────────────────────
function renderDisplayHistory(display_history: string[]): void {
  if (display_history.length === 0) return;
  for (const item of display_history) {
    if (item.startsWith('<NPC_respond>') && item.endsWith('</NPC_respond>')) {
      const content = item.slice('<NPC_respond>'.length, -'</NPC_respond>'.length);
      print(`\n[NPC] ${content}`, C.magenta);
    } else {
      print(`\n${item}`, C.white);
    }
  }
}

// ──────────────────────────────────────────────
// 加载 app-settings.json
// ──────────────────────────────────────────────
function loadSettings(): SharedState {
  // 尝试从脚本所在目录或当前工作目录找 app-settings.json
  const candidates = [
    path.join(__dirname, '..', 'app-settings.json'),  // src 的上一级（CLI_MODE/）
    path.join(process.cwd(), 'app-settings.json'),
    path.join(process.cwd(), 'CLI_MODE', 'app-settings.json'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      try {
        const raw = fs.readFileSync(candidate, 'utf-8');
        const json: AppSettings = JSON.parse(raw);
        const settings = SharedState.fromJson(json);
        print(`[配置] 已从 ${candidate} 读取配置`, C.green);
        return settings;
      } catch (e) {
        print(`[配置] 解析 ${candidate} 失败: ${e}`, C.red);
      }
    }
  }

  print('[配置] 未找到 app-settings.json，使用默认配置', C.yellow);
  print('[配置] 请在 CLI_MODE/ 目录下创建 app-settings.json', C.yellow);
  return new SharedState();
}

// ──────────────────────────────────────────────
// 等待 MCP_Server 就绪
// ──────────────────────────────────────────────
async function waitForServer(settings: SharedState, maxRetries = 10): Promise<boolean> {
  const url = `http://${settings.MCP_Server}:${settings.port}/game/status`;
  print(`[连接] 正在等待 MCP_Server (${url})...`, C.yellow);
  for (let i = 0; i < maxRetries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        print(`[连接] MCP_Server 已就绪`, C.green);
        return true;
      }
    } catch (e) {
      // 继续等待
    }
    print(`[连接] 第 ${i + 1}/${maxRetries} 次尝试失败，等待 2 秒...`, C.gray);
    await new Promise(r => setTimeout(r, 2000));
  }
  print('[连接] 无法连接到 MCP_Server，请检查服务是否启动', C.red);
  return false;
}

// ──────────────────────────────────────────────
// 初始化游戏（游戏初始化 → 设置玩家名字 → 第一轮对话）
// ──────────────────────────────────────────────
async function initGame(settings: SharedState): Promise<boolean> {
  const server = `http://${settings.MCP_Server}:${settings.port}`;

  print('\n[初始化] 正在重置游戏状态...', C.yellow);
  try {
    const res = await fetch(`${server}/initialize`);
    if (!res.ok) {
      print(`[初始化] 游戏重置失败: ${res.status}`, C.red);
      return false;
    }
    print('[初始化] 游戏状态已重置', C.green);
  } catch (e) {
    print(`[初始化] 无法连接到 MCP_Server: ${e}`, C.red);
    return false;
  }

  return true;
}

async function setPlayerName(settings: SharedState, name: string): Promise<boolean> {
  const server = `http://${settings.MCP_Server}:${settings.port}`;
  try {
    const res = await fetch(`${server}/initialize_name`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      print(`[初始化] 设置玩家名字失败: ${res.status}`, C.red);
      return false;
    }
    print(`[初始化] 玩家名字已设置为: ${name}`, C.green);
    return true;
  } catch (e) {
    print(`[初始化] 设置玩家名字异常: ${e}`, C.red);
    return false;
  }
}

// ──────────────────────────────────────────────
// 显示游戏状态摘要
// ──────────────────────────────────────────────
async function showGameStatus(settings: SharedState): Promise<void> {
  const server = `http://${settings.MCP_Server}:${settings.port}`;
  try {
    const res = await fetch(`${server}/game/status`);
    const data: any = await res.json();
    printSep();
    print(`玩家: ${data.player?.name ?? '未知'}  |  世界: ${data.current_world ?? '未知'}`, C.cyan);
    print(
      `等级: ${data.player?.level ?? '-'}  HP: ${data.player?.hp ?? '-'}  CON: ${data.player?.CON ?? '-'}  DEX: ${data.player?.DEX ?? '-'}  INT: ${data.player?.INT ?? '-'}  EGO: ${data.player?.EGO ?? '-'}`,
      C.gray
    );
    if ((data.NPCs ?? []).length > 0) {
      print(`NPC: ${data.NPCs.map((n: any) => n.name).join(', ')}`, C.gray);
    }
    if ((data.player?._partys ?? []).length > 0) {
      print(`队友: ${data.player._partys.map((p: any) => p.name).join(', ')}`, C.gray);
    }
    printSep();
  } catch (e) {
    print(`[状态] 获取游戏状态失败: ${e}`, C.red);
  }
}

// ──────────────────────────────────────────────
// 主程序
// ──────────────────────────────────────────────
async function main() {
  printHeader();

  // 1. 加载配置
  const settings = loadSettings();

  if (!settings.apikey || settings.apikey.trim() === '') {
    print('[错误] apikey 未配置，请检查 app-settings.json', C.red);
    process.exit(1);
  }

  // 2. 等待 MCP_Server
  const serverReady = await waitForServer(settings);
  if (!serverReady) {
    print('[错误] MCP_Server 不可用，程序退出', C.red);
    process.exit(1);
  }

  // 3. 创建 Logger 和 Dialogue
  const logDir = path.join(path.dirname(path.join(__dirname, '..')), 'logs');
  const logger = new Logger(logDir);
  const dialogue = new Dialogue(settings, logger);

  // 4. 使用 readline 进行交互
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const question = (prompt: string): Promise<string> =>
    new Promise(resolve => rl.question(prompt, resolve));

  // 5. 询问是否初始化新游戏
  print('\n是否初始化新游戏? (y/n，默认 y): ', C.yellow);
  const initAnswer = (await question(C.yellow + '> ' + C.reset)).trim().toLowerCase();
  const shouldInit = initAnswer !== 'n';

  let playerName = '玩家';
  if (shouldInit) {
    // 初始化游戏
    const initOk = await initGame(settings);
    if (!initOk) {
      print('[错误] 游戏初始化失败', C.red);
      rl.close();
      process.exit(1);
    }

    // 询问玩家名字
    const nameInput = (await question(C.cyan + '请输入玩家名字（默认：玩家）: ' + C.reset)).trim();
    playerName = nameInput || '玩家';
    const nameOk = await setPlayerName(settings, playerName);
    if (!nameOk) {
      print('[警告] 设置玩家名字失败，使用默认名字', C.yellow);
    }

    // 游戏初始化对话（World + Player Agent 的初始化轮次）
    print('\n[游戏开始] 正在进行游戏初始化...', C.yellow);
    print('[提示] 第一轮将调用 AI 生成游戏开场，请稍等...', C.gray);
    settings.display_history = [];

    await dialogue.Command_dialogue('开始游戏', true);

    print('\n' + C.bold + C.green + '=== 游戏开始 ===' + C.reset);
    renderDisplayHistory(settings.display_history);
    settings.display_history = [];
  } else {
    print('[提示] 跳过初始化，直接进入交互', C.gray);
    // 从服务器获取玩家名字
    try {
      const res = await fetch(`http://${settings.MCP_Server}:${settings.port}/game/status`);
      const data: any = await res.json();
      playerName = data.player?.name ?? '玩家';
    } catch (e) { /* 忽略 */ }
  }

  // 6. 显示游戏状态
  await showGameStatus(settings);

  // 7. 主交互循环
  print('\n[提示] 输入你的行动指令，开始游戏', C.cyan);
  print('[提示] 特殊命令：/status 查看状态 | /quit 退出 | /log 查看日志路径', C.gray);
  printSep();

  while (true) {
    const input = (await question(C.bold + C.yellow + `\n[${playerName}] > ` + C.reset)).trim();

    if (!input) continue;

    // 特殊命令处理
    if (input === '/quit' || input === '/exit') {
      print('\n[退出] 感谢游玩！', C.cyan);
      print(`[日志] 会话日志已保存至: ${logger.get_session_log_path()}`, C.gray);
      print(`[日志] 本次共记录 ${logger.get_call_count()} 次 AI 接口调用`, C.gray);
      rl.close();
      break;
    }

    if (input === '/status') {
      await showGameStatus(settings);
      continue;
    }

    if (input === '/log') {
      print(`[日志] 会话日志: ${logger.get_session_log_path()}`, C.green);
      print(`[日志] 已记录 ${logger.get_call_count()} 次 AI 接口调用`, C.gray);
      continue;
    }

    if (input === '/help') {
      print('[帮助] 可用命令:', C.cyan);
      print('  /status - 显示当前游戏状态', C.gray);
      print('  /log    - 显示日志文件路径', C.gray);
      print('  /quit   - 退出游戏', C.gray);
      print('  其他任意输入 - 作为玩家行动指令发送给 AI', C.gray);
      continue;
    }

    // 清空本轮显示历史
    settings.display_history = [];

    print('\n[处理中] 正在处理你的行动...', C.gray);

    try {
      await dialogue.Command_dialogue(input, false);

      // 输出本轮结果
      if (settings.display_history.length > 0) {
        printSep();
        renderDisplayHistory(settings.display_history);
        printSep();
      } else {
        print('[提示] 本轮无输出', C.gray);
      }

      settings.display_history = [];
    } catch (e) {
      print(`[错误] 处理行动时发生异常: ${e}`, C.red);
    }
  }
}

// 启动
main().catch(err => {
  console.error('[致命错误]', err);
  process.exit(1);
});
