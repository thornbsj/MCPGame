/**
 * StoryEditor 后端服务器
 * 提供读写 MCP_Server 配置文件的 API
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const PORT = 3333;
const MCP_SERVER_SRC = path.join(__dirname, '..', 'MCP_Server', 'src');
const NPC_FILE = path.join(MCP_SERVER_SRC, 'default_NPC_config.ts');
const WORLD_FILE = path.join(MCP_SERVER_SRC, 'default_world_configs.ts');
const CONFIG_FILE = path.join(MCP_SERVER_SRC, 'defaultconfig.ts');

// ──────────────────────────────────────────────
// TypeScript 解析器
// ──────────────────────────────────────────────

/** 解析 NPC 配置文件，返回 NPC 数组 */
function parseNPCConfig(content) {
  const npcs = [];
  // 匹配每个 export const xxx:NPC_presets = { ... }
  const blockRe = /export\s+const\s+(\w+)\s*:\s*NPC_presets\s*=\s*\{([\s\S]*?)\n\}/g;
  let m;
  while ((m = blockRe.exec(content)) !== null) {
    const varName = m[1];
    const body = m[2];
    const npc = { varName };

    const nameM = /name\s*:\s*"([^"]*)"/.exec(body);
    npc.name = nameM ? nameM[1] : '';

    const idM = /identity\s*:\s*"([^"]*)"/.exec(body);
    npc.identity = idM ? idM[1] : '';

    // presets: 模板字符串
    const presetsM = /presets\s*:\s*`([\s\S]*?)`\s*\.trim\(\)/.exec(body);
    npc.presets = presetsM ? presetsM[1] : '';

    // preset_dialogue: 数组
    const dialogues = [];
    const dlgBlockM = /preset_dialogue\s*:\s*\[([\s\S]*?)\]/.exec(body);
    if (dlgBlockM) {
      const dlgBlock = dlgBlockM[1];
      const dlgRe = /`([\s\S]*?)`\s*\.trim\(\)/g;
      let dlgM;
      while ((dlgM = dlgRe.exec(dlgBlock)) !== null) {
        dialogues.push(dlgM[1]);
      }
    }
    npc.preset_dialogue = dialogues;
    npcs.push(npc);
  }
  return npcs;
}

/** 解析世界配置文件，返回世界数组 */
function parseWorldConfig(content) {
  const worlds = [];
  // 解析 world_setting_N 的 export const
  const worldRe = /export\s+const\s+(world_setting_\d+)\s*:\s*WorldSettings\s*=\s*\{([\s\S]*?)\n\}/g;
  let m;
  while ((m = worldRe.exec(content)) !== null) {
    const varName = m[1];
    const body = m[2];
    const world = { varName };

    const nameM = /world_name\s*:\s*"([^"]*)"/.exec(body);
    world.world_name = nameM ? nameM[1] : '';

    // world_base_layer — 可能有或没有 .trim()
    const baseM = /world_base_layer\s*:\s*`([\s\S]*?)`(?:\s*\.trim\(\))?/.exec(body);
    world.world_base_layer = baseM ? baseM[1].trim() : '';

    // world_transition — 可能有或没有 .trim()，且内容在 body 之外时需从整体 content 查
    const transM = /world_transition\s*:\s*`([\s\S]*?)`(?:\s*\.trim\(\))?/.exec(body);
    world.world_transition = transM ? transM[1].trim() : '';

    const hasSpecialM = /world_hasSpecial\s*:\s*(true|false)/.exec(body);
    world.world_hasSpecial = hasSpecialM ? hasSpecialM[1] === 'true' : false;

    const isFinalM = /isFinal\s*:\s*(true|false)/.exec(body);
    world.isFinal = isFinalM ? isFinalM[1] === 'true' : false;

    const enemyM = /enemy_prompt\s*:\s*`([\s\S]*?)`/.exec(body);
    world.enemy_prompt = enemyM ? enemyM[1] : '';

    // 解析 stages — 从整个文件中找 worldN_stageM 变量
    const worldIndex = varName.match(/\d+/)[0];
    const stageRe = new RegExp(
      `const\\s+world${worldIndex}_stage(\\d+)\\s*:\\s*GameStage\\s*=\\s*\\{([\\s\\S]*?)\\n\\}`,
      'g'
    );
    const stages = [];
    let sm;
    while ((sm = stageRe.exec(content)) !== null) {
      const stageBody = sm[2];
      const stage = {};

      const questM = /quest_name\s*:\s*'([^']*)'/.exec(stageBody);
      stage.quest_name = questM ? questM[1] : '';

      const toneM = /current_tone\s*:\s*'([^']*)'/.exec(stageBody);
      stage.current_tone = toneM ? toneM[1] : '';

      const stageNumM = /stage\s*:\s*(\d+)/.exec(stageBody);
      stage.stage = stageNumM ? parseInt(stageNumM[1]) : stages.length + 1;

      const limitM = /limitation\s*:\s*'([^']*)'/.exec(stageBody);
      stage.limitation = limitM ? limitM[1] : '';

      const npcsM = /NPCs\s*:\s*'([^']*)'/.exec(stageBody);
      stage.NPCs = npcsM ? npcsM[1] : '';

      // result 可能是模板字符串或普通字符串
      const resultTplM = /result\s*:\s*`([\s\S]*?)`\s*\.trim\(\)/.exec(stageBody);
      const resultStrM = /result\s*:\s*'([^']*)'/.exec(stageBody);
      stage.result = resultTplM ? resultTplM[1] : (resultStrM ? resultStrM[1] : '');

      const condM = /complete_condition\s*:\s*'([^']*)'/.exec(stageBody);
      stage.complete_condition = condM ? condM[1] : '';

      stages.push(stage);
    }
    world.stages = stages;
    worlds.push(world);
  }
  return worlds;
}

/** 解析 defaultconfig 中的可编辑字段 */
function parseDefaultConfig(content) {
  const cfg = {};

  // special_prompt
  const spM = /special_prompt\s*:\s*`([\s\S]*?)`\s*\.trim\(\)/.exec(content);
  cfg.special_prompt = spM ? spM[1] : '';

  const sppM = /special_prompt_player\s*:\s*`([\s\S]*?)`\s*\.trim\(\)/.exec(content);
  cfg.special_prompt_player = sppM ? sppM[1] : '';

  // world_map
  const mapM = /world_map\s*:\s*new Map<string,string>\(\[([\s\S]*?)\]\)/.exec(content);
  const worldMap = [];
  if (mapM) {
    const pairs = mapM[1].matchAll(/\["([^"]+)"\s*,\s*"([^"]+)"\]/g);
    for (const p of pairs) {
      worldMap.push({ from: p[1], to: p[2] });
    }
  }
  cfg.world_map = worldMap;

  // morality/EGO thresholds
  const morM = /morality_threshold\s*:\s*(\d+)/.exec(content);
  cfg.morality_threshold = morM ? parseInt(morM[1]) : 50;

  const egoM = /EGO_threshold\s*:\s*(\d+)/.exec(content);
  cfg.EGO_threshold = egoM ? parseInt(egoM[1]) : 25;

  // endings
  const e1M = /ending_with_high_EGO_and_high_morality\s*:\s*"([^"]*)"/.exec(content);
  cfg.ending_with_high_EGO_and_high_morality = e1M ? e1M[1] : '';

  const e2M = /ending_with_low_EGO_and_low_morality\s*:\s*"([^"]*)"/.exec(content);
  cfg.ending_with_low_EGO_and_low_morality = e2M ? e2M[1] : '';

  const e3M = /ending_with_high_EGO_and_low_morality\s*:\s*"([^"]*)"/.exec(content);
  cfg.ending_with_high_EGO_and_low_morality = e3M ? e3M[1] : '';

  // 最后一个 ending 用模板字符串
  const e4M = /ending_with_low_EGO_and_high_morality\s*:\s*`([\s\S]*?)`/.exec(content);
  const e4SM = /ending_with_low_EGO_and_high_morality\s*:\s*"([^"]*)"/.exec(content);
  cfg.ending_with_low_EGO_and_high_morality = e4M ? e4M[1] : (e4SM ? e4SM[1] : '');

  return cfg;
}

// ──────────────────────────────────────────────
// TypeScript 生成器
// ──────────────────────────────────────────────

function escapeTemplate(str) {
  // 转义模板字符串中的 ` 和 ${ 
  return str.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
}

function escapeSingleQuote(str) {
  return str.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function escapeDoubleQuote(str) {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** 将 NPC 数组序列化回 TypeScript */
function generateNPCConfig(npcs) {
  let out = `import { NPC_presets } from "./defaultconfig"\n\n`;
  for (const npc of npcs) {
    out += `export const ${npc.varName}:NPC_presets = {\n`;
    out += `name:"${escapeDoubleQuote(npc.name)}",\n`;
    out += `identity:"${escapeDoubleQuote(npc.identity)}",\n`;
    out += `presets:\`\n${npc.presets}\n\`.trim(),\n`;
    out += `preset_dialogue: [`;
    for (let i = 0; i < npc.preset_dialogue.length; i++) {
      out += `\`${escapeTemplate(npc.preset_dialogue[i])}\`.trim()`;
      if (i < npc.preset_dialogue.length - 1) out += ',';
    }
    out += `]\n}\n\n`;
  }
  return out.trimEnd() + '\n';
}

/** 将世界数组序列化回 TypeScript */
function generateWorldConfig(worlds) {
  let out = `import { WorldSettings } from "./defaultconfig"\n`;
  out += `import { GameStage } from "./Worldview"\n\n`;

  for (const world of worlds) {
    const idx = world.varName.match(/\d+/)[0];
    // stages
    for (const stage of world.stages) {
      out += `const world${idx}_stage${stage.stage}:GameStage = \n{\n`;
      out += `  quest_name:'${escapeSingleQuote(stage.quest_name)}',\n`;
      out += `  current_tone:'${escapeSingleQuote(stage.current_tone)}',\n`;
      out += `  stage: ${stage.stage},\n`;
      out += `  limitation:'${escapeSingleQuote(stage.limitation)}',\n`;
      out += `  NPCs:'${escapeSingleQuote(stage.NPCs)}',\n`;
      // result — 如果含换行或反引号风险，用模板字符串
      if (stage.result.includes('\n') || stage.result.includes('`')) {
        out += `  result:\`${escapeTemplate(stage.result)}\`.trim(),\n`;
      } else {
        out += `  result:'${escapeSingleQuote(stage.result)}',\n`;
      }
      out += `  complete_condition:'${escapeSingleQuote(stage.complete_condition)}'\n`;
      out += `}\n\n`;
    }

    out += `export const ${world.varName}:WorldSettings = {\n`;
    out += `  world_name:"${escapeDoubleQuote(world.world_name)}",\n`;
    out += `  world_base_layer: \`${escapeTemplate(world.world_base_layer)}\`.trim(),\n`;
    out += `  world_stages: new Map<number, GameStage>([\n`;
    for (const stage of world.stages) {
      out += `    [${stage.stage},world${idx}_stage${stage.stage}],\n`;
    }
    out += `  ]),\n`;
    out += `  world_transition: \`${escapeTemplate(world.world_transition)}\`.trim()\n  ,\n`;
    out += `  world_hasSpecial: ${world.world_hasSpecial},\n`;
    out += `  isFinal: ${world.isFinal},\n`;
    out += `  enemy_prompt:\`${escapeTemplate(world.enemy_prompt)}\`\n`;
    out += `}\n\n`;
  }
  return out.trimEnd() + '\n';
}

/** 将 defaultconfig 中可编辑部分写回（其余保留原文） */
function generateDefaultConfig(originalContent, cfg) {
  let content = originalContent;

  // special_prompt
  content = content.replace(
    /special_prompt\s*:`[\s\S]*?`\s*\.trim\(\)/,
    `special_prompt:\`${escapeTemplate(cfg.special_prompt)}\`.trim()`
  );

  // special_prompt_player
  content = content.replace(
    /special_prompt_player\s*:`[\s\S]*?`\s*\.trim\(\)/,
    `special_prompt_player:\`${escapeTemplate(cfg.special_prompt_player)}\`.trim()`
  );

  // world_map
  const newMapEntries = cfg.world_map
    .map(p => `  ["${escapeDoubleQuote(p.from)}","${escapeDoubleQuote(p.to)}"]`)
    .join(',\n');
  content = content.replace(
    /world_map\s*:new Map<string,string>\(\[[\s\S]*?\]\)/,
    `world_map:new Map<string,string>([\n${newMapEntries}\n])`
  );

  // thresholds
  content = content.replace(/morality_threshold\s*:\s*\d+/, `morality_threshold:${cfg.morality_threshold}`);
  content = content.replace(/EGO_threshold\s*:\s*\d+/, `EGO_threshold:${cfg.EGO_threshold}`);

  // endings (double-quoted strings)
  content = content.replace(
    /ending_with_high_EGO_and_high_morality\s*:"[^"]*"/,
    `ending_with_high_EGO_and_high_morality:"${escapeDoubleQuote(cfg.ending_with_high_EGO_and_high_morality)}"`
  );
  content = content.replace(
    /ending_with_low_EGO_and_low_morality\s*:"[^"]*"/,
    `ending_with_low_EGO_and_low_morality:"${escapeDoubleQuote(cfg.ending_with_low_EGO_and_low_morality)}"`
  );
  content = content.replace(
    /ending_with_high_EGO_and_low_morality\s*:"[^"]*"/,
    `ending_with_high_EGO_and_low_morality:"${escapeDoubleQuote(cfg.ending_with_high_EGO_and_low_morality)}"`
  );
  // 最后一个 ending — 模板字符串
  content = content.replace(
    /ending_with_low_EGO_and_high_morality\s*:`[\s\S]*?`/,
    `ending_with_low_EGO_and_high_morality:\`${escapeTemplate(cfg.ending_with_low_EGO_and_high_morality)}\``
  );

  return content;
}

// ──────────────────────────────────────────────
// 验证器
// ──────────────────────────────────────────────

function validateNPCs(npcs) {
  const errors = [];
  for (const npc of npcs) {
    const prefix = `NPC[${npc.varName}]`;
    if (!npc.name) errors.push(`${prefix}: name 为空`);
    if (!npc.identity) errors.push(`${prefix}: identity 为空`);
    if (!npc.presets) errors.push(`${prefix}: presets 为空`);
    if (!npc.preset_dialogue || npc.preset_dialogue.length === 0)
      errors.push(`${prefix}: preset_dialogue 为空（至少需要 1 条示例对话）`);
  }
  return errors;
}

function validateWorlds(worlds) {
  const errors = [];
  for (const world of worlds) {
    const prefix = `World[${world.varName}]`;
    if (!world.world_name) errors.push(`${prefix}: world_name 为空`);
    if (!world.world_base_layer) errors.push(`${prefix}: world_base_layer 为空`);
    if (!world.world_transition) errors.push(`${prefix}: world_transition 为空`);
    if (!world.enemy_prompt) errors.push(`${prefix}: enemy_prompt 为空`);
    if (!world.stages || world.stages.length === 0) {
      errors.push(`${prefix}: 没有任何 stage`);
    } else {
      for (const stage of world.stages) {
        const sp = `${prefix} Stage[${stage.stage}]`;
        if (!stage.quest_name) errors.push(`${sp}: quest_name 为空`);
        if (!stage.current_tone) errors.push(`${sp}: current_tone 为空`);
        // result 可以为空（如终焉世界最后阶段），不阻断保存，仅作提示
      }
    }
  }
  return errors;
}

function validateDefaultConfig(cfg) {
  const errors = [];
  if (!cfg.special_prompt) errors.push('defaultconfig: special_prompt 为空');
  if (!cfg.special_prompt_player) errors.push('defaultconfig: special_prompt_player 为空');
  if (!cfg.world_map || cfg.world_map.length === 0)
    errors.push('defaultconfig: world_map 为空（世界跳转路径缺失）');
  const endings = [
    'ending_with_high_EGO_and_high_morality',
    'ending_with_low_EGO_and_low_morality',
    'ending_with_high_EGO_and_low_morality',
    'ending_with_low_EGO_and_high_morality',
  ];
  for (const k of endings) {
    if (!cfg[k]) errors.push(`defaultconfig: ${k} 为空`);
  }
  return errors;
}

// ──────────────────────────────────────────────
// HTTP 服务器
// ──────────────────────────────────────────────

function sendJSON(res, data, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(data));
}

function sendError(res, msg, status = 500) {
  sendJSON(res, { ok: false, error: msg }, status);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => (body += chunk));
    req.on('end', () => {
      try { resolve(JSON.parse(body)); }
      catch (e) { reject(new Error('JSON parse error: ' + e.message)); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;

  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  // ── GET /api/load ── 读取并解析所有配置
  if (req.method === 'GET' && pathname === '/api/load') {
    try {
      const npcContent = fs.readFileSync(NPC_FILE, 'utf-8');
      const worldContent = fs.readFileSync(WORLD_FILE, 'utf-8');
      const configContent = fs.readFileSync(CONFIG_FILE, 'utf-8');
      sendJSON(res, {
        ok: true,
        npcs: parseNPCConfig(npcContent),
        worlds: parseWorldConfig(worldContent),
        config: parseDefaultConfig(configContent),
      });
    } catch (e) {
      sendError(res, e.message);
    }
    return;
  }

  // ── POST /api/validate ── 仅验证，不写文件
  if (req.method === 'POST' && pathname === '/api/validate') {
    try {
      const body = await readBody(req);
      const errors = [
        ...validateNPCs(body.npcs || []),
        ...validateWorlds(body.worlds || []),
        ...validateDefaultConfig(body.config || {}),
      ];
      sendJSON(res, { ok: true, valid: errors.length === 0, errors });
    } catch (e) {
      sendError(res, e.message);
    }
    return;
  }

  // ── POST /api/save ── 验证 + 写文件
  if (req.method === 'POST' && pathname === '/api/save') {
    try {
      const body = await readBody(req);
      const errors = [
        ...validateNPCs(body.npcs || []),
        ...validateWorlds(body.worlds || []),
        ...validateDefaultConfig(body.config || {}),
      ];
      if (errors.length > 0) {
        sendJSON(res, { ok: false, valid: false, errors }, 400);
        return;
      }

      // 备份原文件
      const ts = Date.now();
      fs.copyFileSync(NPC_FILE, NPC_FILE + `.bak.${ts}`);
      fs.copyFileSync(WORLD_FILE, WORLD_FILE + `.bak.${ts}`);
      fs.copyFileSync(CONFIG_FILE, CONFIG_FILE + `.bak.${ts}`);

      // 写新内容
      fs.writeFileSync(NPC_FILE, generateNPCConfig(body.npcs), 'utf-8');
      fs.writeFileSync(WORLD_FILE, generateWorldConfig(body.worlds), 'utf-8');
      const originalConfig = fs.readFileSync(CONFIG_FILE + `.bak.${ts}`, 'utf-8');
      fs.writeFileSync(CONFIG_FILE, generateDefaultConfig(originalConfig, body.config), 'utf-8');

      sendJSON(res, { ok: true, message: '保存成功，原文件已备份。' });
    } catch (e) {
      sendError(res, e.message);
    }
    return;
  }

  // ── POST /api/restore ── 恢复最近一次备份
  if (req.method === 'POST' && pathname === '/api/restore') {
    try {
      // 找到最新的备份
      const srcFiles = fs.readdirSync(MCP_SERVER_SRC);
      const findLatest = (base) => {
        const baks = srcFiles
          .filter(f => f.startsWith(path.basename(base) + '.bak.'))
          .map(f => ({ f, ts: parseInt(f.split('.bak.')[1]) }))
          .sort((a, b) => b.ts - a.ts);
        return baks.length > 0 ? path.join(MCP_SERVER_SRC, baks[0].f) : null;
      };

      const npcBak = findLatest(NPC_FILE);
      const worldBak = findLatest(WORLD_FILE);
      const cfgBak = findLatest(CONFIG_FILE);

      if (!npcBak && !worldBak && !cfgBak) {
        sendJSON(res, { ok: false, error: '没有找到任何备份文件。' }, 404);
        return;
      }

      if (npcBak) fs.copyFileSync(npcBak, NPC_FILE);
      if (worldBak) fs.copyFileSync(worldBak, WORLD_FILE);
      if (cfgBak) fs.copyFileSync(cfgBak, CONFIG_FILE);

      sendJSON(res, { ok: true, message: '已从最近备份恢复。' });
    } catch (e) {
      sendError(res, e.message);
    }
    return;
  }

  // ── GET / ── 返回 HTML 编辑器
  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    try {
      const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf-8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    } catch (e) {
      sendError(res, 'index.html not found');
    }
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`StoryEditor running at http://localhost:${PORT}`);
  console.log(`MCP_Server src: ${MCP_SERVER_SRC}`);
});
