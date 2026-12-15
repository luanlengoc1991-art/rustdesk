#!/usr/bin/env node
// Đăng ký RustDesk MCP Server vào Antigravity, Claude Code và Codex (an toàn, sao lưu .bak trước khi ghi, không đụng cấu hình khác).
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_MCP_SCRIPT = path.join(__dirname, 'rustdesk-mcp.cjs');

function writeAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) {
    try { fs.copyFileSync(filePath, `${filePath}.bak`); } catch { /* bỏ qua */ }
  }
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

function registerJsonMcp(filePath, serverName, entry) {
  let obj = {};
  if (fs.existsSync(filePath)) {
    obj = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  if (!obj.mcpServers || typeof obj.mcpServers !== 'object') obj.mcpServers = {};
  obj.mcpServers[serverName] = entry;
  writeAtomic(filePath, JSON.stringify(obj, null, 2) + '\n');
  return filePath;
}

function registerCodexToml(filePath, serverName, command, args) {
  const esc = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const block = [
    `[mcp_servers.${serverName}]`,
    `command = ${esc(command)}`,
    `args = [${args.map(esc).join(', ')}]`,
  ].join('\n');

  let txt = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  const re = new RegExp(`\\[mcp_servers\\.${serverName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\][\\s\\S]*?(?=\\r?\\n\\[|$)`);
  if (re.test(txt)) {
    txt = txt.replace(re, block);
  } else {
    txt = txt.trimEnd() ? `${txt.trimEnd()}\n\n${block}\n` : `${block}\n`;
  }
  writeAtomic(filePath, txt);
  return filePath;
}

function registerAll({ home = os.homedir(), nodePath = process.execPath, mcpScript = DEFAULT_MCP_SCRIPT } = {}) {
  const results = {};
  const agyFile = path.join(home, '.gemini', 'antigravity', 'mcp_config.json');
  const claudeFile = path.join(home, '.claude.json');
  const codexFile = path.join(home, '.codex', 'config.toml');

  results.antigravity = registerJsonMcp(agyFile, 'rustdesk', {
    command: nodePath,
    args: [mcpScript],
  });
  results.claude = registerJsonMcp(claudeFile, 'rustdesk', {
    type: 'stdio',
    command: nodePath,
    args: [mcpScript],
  });
  results.codex = registerCodexToml(codexFile, 'rustdesk', nodePath, [mcpScript]);
  return results;
}

if (require.main === module) {
  const res = registerAll();
  console.log('Đã đăng ký RustDesk MCP Server vào 3 nền tảng:', JSON.stringify(res, null, 2));
}

module.exports = { registerAll, registerJsonMcp, registerCodexToml };
