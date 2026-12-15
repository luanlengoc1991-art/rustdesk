'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MCP_FILE = path.join(__dirname, 'rustdesk-mcp.cjs');
const SETUP_PS1 = path.join(__dirname, 'setup-unattended.ps1');

test('parseTomlSafe & getStatus: nhận diện đúng trạng thái Unattended và KHÔNG BAO GIỜ lộ mật khẩu/khoá bí mật', () => {
  const mod = require(MCP_FILE);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-mcp-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'RustDesk.toml'), [
      "enc_id = 'SECRET_ENC_ID_999'",
      "password = 'SUPER_SECRET_PASSWORD_HASH'",
      "salt = 'SECRET_SALT_123'",
      "key_pair = ['PRIV_KEY_ABC', 'PUB_KEY_DEF']",
    ].join('\n'), 'utf8');

    fs.writeFileSync(path.join(tmpDir, 'RustDesk2.toml'), [
      "rendezvous_server = 'rs-ny.rustdesk.com:21116'",
      'nat_type = 1',
      '',
      '[options]',
      "approve-mode = 'password'",
      "verification-method = 'use-permanent-password'",
      "direct-server = 'Y'",
      "enable-lan-discovery = 'Y'",
      "local-ip-addr = '192.168.1.18'",
    ].join('\n'), 'utf8');

    fs.writeFileSync(path.join(tmpDir, 'RustDesk_local.toml'), [
      "fav = ['123456789']",
    ].join('\n'), 'utf8');

    const peersDir = path.join(tmpDir, 'peers');
    fs.mkdirSync(peersDir, { recursive: true });
    fs.writeFileSync(path.join(peersDir, '123456789.toml'), [
      "password = 'PEER_SECRET_PW_DO_NOT_LEAK'",
      "alias = 'May Cong Ty'",
      '[info]',
      "username = 'ADMIN'",
      "hostname = 'ALPHA-PC'",
      "platform = 'Windows'",
    ].join('\n'), 'utf8');

    const status = mod.inspectConfigDir(tmpDir);
    assert.equal(status.permanentPasswordSet, true);
    assert.equal(status.approveMode, 'password');
    assert.equal(status.verificationMethod, 'use-permanent-password');
    assert.equal(status.directServer, true);
    assert.equal(status.lanDiscovery, true);
    assert.equal(status.lanIp, '192.168.1.18');
    assert.equal(status.rendezvousServer, 'rs-ny.rustdesk.com:21116');

    const jsonStatus = JSON.stringify(status);
    assert.ok(!jsonStatus.includes('SUPER_SECRET_PASSWORD_HASH'), 'không lộ password');
    assert.ok(!jsonStatus.includes('SECRET_SALT_123'), 'không lộ salt');
    assert.ok(!jsonStatus.includes('PRIV_KEY_ABC'), 'không lộ key_pair');
    assert.ok(!jsonStatus.includes('SECRET_ENC_ID_999'), 'không lộ enc_id');

    const peers = mod.listPeersInDir(tmpDir);
    assert.equal(peers.length, 1);
    assert.equal(peers[0].id, '123456789');
    assert.equal(peers[0].alias, 'May Cong Ty');
    assert.equal(peers[0].hostname, 'ALPHA-PC');
    assert.equal(peers[0].favorite, true);
    assert.ok(!JSON.stringify(peers).includes('PEER_SECRET_PW_DO_NOT_LEAK'), 'không lộ mật khẩu peer');

    const ready = mod.evaluateUnattended({
      serviceInstalled: true,
      serviceRunning: true,
      config: status,
    });
    assert.equal(ready.ready, true);
    assert.deepEqual(ready.missing, []);

    const notReady = mod.evaluateUnattended({
      serviceInstalled: false,
      serviceRunning: false,
      config: { permanentPasswordSet: false, approveMode: '', verificationMethod: '' },
    });
    assert.equal(notReady.ready, false);
    assert.ok(notReady.missing.length >= 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('validatePeerId: chấp nhận ID hợp lệ và chặn tuyệt đối chuỗi tiêm lệnh', () => {
  const mod = require(MCP_FILE);
  assert.equal(mod.validatePeerId('39765282'), '39765282');
  assert.equal(mod.validatePeerId('192.168.1.18:21118'), '192.168.1.18:21118');
  assert.throws(() => mod.validatePeerId('123; calc.exe'), /không hợp lệ/i);
  assert.throws(() => mod.validatePeerId('--install'), /không hợp lệ/i);
  assert.throws(() => mod.validatePeerId(''), /không hợp lệ/i);
});

test('Giao thức stdio JSON-RPC 2.0 MCP: initialize, tools/list và tools/call rustdesk_status hoạt động chuẩn', async () => {
  const child = spawn(process.execPath, [MCP_FILE], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = [];
  let buf = '';
  const waiters = [];

  child.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (waiters.length) waiters.shift()(msg);
      else lines.push(msg);
    }
  });

  const nextMsg = () => new Promise((resolve, reject) => {
    if (lines.length) return resolve(lines.shift());
    const tm = setTimeout(() => reject(new Error('MCP response timeout')), 6000);
    waiters.push((m) => { clearTimeout(tm); resolve(m); });
  });

  const send = (obj) => child.stdin.write(JSON.stringify(obj) + '\n');

  try {
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    const r1 = await nextMsg();
    assert.equal(r1.id, 1);
    assert.equal(r1.result.serverInfo.name, 'rustdesk');

    send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const r2 = await nextMsg();
    const names = r2.result.tools.map((t) => t.name);
    for (const req of ['rustdesk_status', 'rustdesk_peers', 'rustdesk_connect', 'rustdesk_open', 'rustdesk_setup_unattended']) {
      assert.ok(names.includes(req), `thiếu tool ${req}`);
    }

    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'rustdesk_status', arguments: {} } });
    const r3 = await nextMsg();
    assert.equal(r3.id, 3);
    assert.ok(!r3.result.isError);
    const parsed = JSON.parse(r3.result.content[0].text);
    assert.equal(typeof parsed.installed, 'boolean');
    assert.equal(typeof parsed.unattended.ready, 'boolean');

    assert.ok(fs.existsSync(SETUP_PS1), 'phải có file setup-unattended.ps1');
    const psRaw = fs.readFileSync(SETUP_PS1);
    assert.equal(psRaw[0] === 0xef && psRaw[1] === 0xbb && psRaw[2] === 0xbf && psRaw[3] !== 0xef, true, 'setup-unattended.ps1 phải có đúng 1 UTF-8 BOM duy nhất cho PowerShell 5.1');
    assert.doesNotMatch(psRaw.toString('utf8'), /--silent-install'\s+-Wait/, 'không dùng -Wait với --silent-install tránh treo do tray chạy nền');
  } finally {
    child.stdin.end();
    child.kill();
  }
});

test('register-mcp: gắn chuẩn vào Antigravity, Claude Code và Codex mà không làm hỏng cấu hình cũ', () => {
  const reg = require(path.join(__dirname, 'register-mcp.cjs'));
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-reg-'));
  try {
    fs.mkdirSync(path.join(tmpHome, '.gemini', 'antigravity'), { recursive: true });
    fs.mkdirSync(path.join(tmpHome, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(tmpHome, '.gemini', 'antigravity', 'mcp_config.json'), JSON.stringify({ mcpServers: { existing: { command: 'node' } } }));
    fs.writeFileSync(path.join(tmpHome, '.claude.json'), JSON.stringify({ mcpServers: { existing: { type: 'http' } }, other: 1 }));
    fs.writeFileSync(path.join(tmpHome, '.codex', 'config.toml'), "[mcp_servers.existing]\ncommand = 'node'\nargs = ['a.js']\n");

    reg.registerAll({ home: tmpHome, nodePath: 'C:\\Program Files\\nodejs\\node.exe', mcpScript: MCP_FILE });

    const agy = JSON.parse(fs.readFileSync(path.join(tmpHome, '.gemini', 'antigravity', 'mcp_config.json'), 'utf8'));
    assert.ok(agy.mcpServers.existing && agy.mcpServers.rustdesk);
    assert.deepEqual(agy.mcpServers.rustdesk.args, [MCP_FILE]);

    const cl = JSON.parse(fs.readFileSync(path.join(tmpHome, '.claude.json'), 'utf8'));
    assert.equal(cl.other, 1);
    assert.equal(cl.mcpServers.rustdesk.type, 'stdio');

    const cx = fs.readFileSync(path.join(tmpHome, '.codex', 'config.toml'), 'utf8');
    assert.match(cx, /\[mcp_servers\.existing\]/);
    assert.match(cx, /\[mcp_servers\.rustdesk\]/);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Start-Process quoting: chạy chuẩn script PowerShell nằm trong thư mục có dấu cách ("CLAUDE CURSO LUAN") kèm cờ -AutoPassword', () => {
  if (process.platform !== 'win32') return;
  const { execFileSync } = require('node:child_process');
  const spacedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'CLAUDE CURSO TEST '));
  try {
    const ps1 = path.join(spacedDir, 'setup test.ps1');
    const out = path.join(spacedDir, 'done.txt');
    fs.writeFileSync(ps1, `param([switch]$AutoPassword)\nif ($AutoPassword) { 'READY_OK' | Set-Content -LiteralPath '${out.replace(/'/g, "''")}' -Encoding UTF8 }\n`, 'utf8');
    const quotedScript = `"${ps1.replace(/"/g, '\\"')}"`;
    const cliLine = `-NoProfile -STA -ExecutionPolicy Bypass -File ${quotedScript} -AutoPassword`;
    const psSingleQuoted = `'${cliLine.replace(/'/g, "''")}'`;
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -Wait -ArgumentList ${psSingleQuoted}`,
    ], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.equal(fs.readFileSync(out, 'utf8').trim(), 'READY_OK');
  } finally {
    fs.rmSync(spacedDir, { recursive: true, force: true });
  }
});

test('setup-unattended.ps1: cú pháp PowerShell 5.1 sạch 0 lỗi, kiểm tra ACK Done!, sinh mật khẩu dễ gõ trên iPhone và hiển thị TopMost trực tiếp từ RAM', () => {
  if (process.platform !== 'win32') return;
  const { execFileSync } = require('node:child_process');
  const src = fs.readFileSync(SETUP_PS1, 'utf8');
  assert.match(src, /\^\s*Done!\$/, 'phải kiểm tra phản hồi ACK Done! từ RustDesk daemon');
  assert.match(src, /Show-TopMostCredentialCard/, 'phải mở hộp thoại TopMost trực tiếp từ biến trong RAM');
  assert.doesNotMatch(src, /Get-Clipboard/, 'tuyệt đối không đọc lại từ Get-Clipboard tránh lệch mật khẩu cũ');

  const genOut = execFileSync('powershell.exe', [
    '-NoProfile',
    '-STA',
    '-ExecutionPolicy', 'Bypass',
    '-File', SETUP_PS1,
    '-TestGeneratorOnly',
  ], { encoding: 'utf8', windowsHide: true, timeout: 10000 }).trim();
  assert.equal(genOut, 'GENERATOR_OK');
});
