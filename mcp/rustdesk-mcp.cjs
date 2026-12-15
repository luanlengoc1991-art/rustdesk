#!/usr/bin/env node
// RustDesk MCP Server (stdio, JSON-RPC 2.0) — không phụ thuộc thư viện ngoài.
// Cung cấp trạng thái RustDesk, danh sách máy đã lưu (peers), kết nối nhanh và mở trình cài đặt Unattended (qua UAC chính thức).
// Nguyên tắc bảo mật: TUYỆT ĐỐI không đọc/xuất mật khẩu, khoá riêng, salt hay vượt quyền UAC Windows.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { execFileSync, spawn } = require('node:child_process');

const SETUP_SCRIPT = path.join(__dirname, 'setup-unattended.ps1');
const INSTALLED_EXE = 'C:\\Program Files\\RustDesk\\rustdesk.exe';
const USER_CONFIG_DIR = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'RustDesk', 'config');
const SERVICE_CONFIG_DIR = 'C:\\Windows\\ServiceProfiles\\LocalService\\AppData\\Roaming\\RustDesk\\config';

// Cache mtime+size tránh đọc lại tệp TOML lặp không cần thiết (LDC Rule #11a)
const textCache = new Map();
function readCachedText(filePath) {
  let st;
  try { st = fs.statSync(filePath); } catch { return null; }
  if (!st.isFile()) return null;
  const sig = `${st.mtimeMs}|${st.size}`;
  const hit = textCache.get(filePath);
  if (hit && hit.sig === sig) return hit.text;
  let txt;
  try { txt = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''); } catch { return null; }
  if (textCache.size > 64) textCache.clear();
  textCache.set(filePath, { sig, text: txt });
  return txt;
}

function unquoteToml(raw) {
  const s = String(raw || '').trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseSimpleToml(text) {
  const root = {};
  let section = root;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const secMatch = /^\[([^\]]+)\]$/.exec(line);
    if (secMatch) {
      const name = secMatch[1].trim();
      if (!root[name] || typeof root[name] !== 'object') root[name] = {};
      section = root[name];
      continue;
    }
    const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    const valRaw = kv[2].trim();
    if (valRaw.startsWith('[') && valRaw.endsWith(']')) {
      const inner = valRaw.slice(1, -1).trim();
      section[key] = inner
        ? inner.split(',').map((x) => unquoteToml(x)).filter(Boolean)
        : [];
    } else {
      section[key] = unquoteToml(valRaw);
    }
  }
  return root;
}

function inspectConfigDir(dir) {
  const t1 = readCachedText(path.join(dir, 'RustDesk.toml')) || '';
  const t2 = readCachedText(path.join(dir, 'RustDesk2.toml')) || '';
  const markerRaw = readCachedText(path.join(dir, 'lnl-unattended-status.json'));
  let marker = null;
  if (markerRaw) {
    try { marker = JSON.parse(markerRaw); } catch { marker = null; }
  }

  const parsed1 = parseSimpleToml(t1);
  const parsed2 = parseSimpleToml(t2);
  const opts = (parsed2.options && typeof parsed2.options === 'object') ? parsed2.options : {};

  // Tuyệt đối chỉ kiểm tra boolean có/không đặt mật khẩu, KHÔNG lưu hay trả giá trị mật khẩu/salt/key_pair/enc_id
  const permanentPasswordSet = Boolean(
    (typeof parsed1.password === 'string' && parsed1.password.trim().length > 0)
    || marker?.permanentPasswordSet === true,
  );
  const approveMode = String(opts['approve-mode'] || marker?.approveMode || '').trim();
  const verificationMethod = String(opts['verification-method'] || marker?.verificationMethod || '').trim();
  const directServer = String(opts['direct-server'] || marker?.directServer || '').toUpperCase() === 'Y';
  const lanDiscovery = String(opts['enable-lan-discovery'] || marker?.lanDiscovery || '').toUpperCase() === 'Y';
  const lanIp = String(opts['local-ip-addr'] || marker?.lanIp || '').trim();
  const rendezvousServer = String(parsed2.rendezvous_server || '').trim();

  return {
    configDir: dir,
    permanentPasswordSet,
    approveMode,
    verificationMethod,
    directServer,
    lanDiscovery,
    lanIp,
    rendezvousServer,
    markerVerifiedAt: marker?.verifiedAt || null,
  };
}

function listPeersInDir(dir) {
  const localTxt = readCachedText(path.join(dir, 'RustDesk_local.toml')) || '';
  const localParsed = parseSimpleToml(localTxt);
  const favSet = new Set(Array.isArray(localParsed.fav) ? localParsed.fav.map(String) : []);

  const peersDir = path.join(dir, 'peers');
  let entries = [];
  try { entries = fs.readdirSync(peersDir, { withFileTypes: true }); } catch { return []; }

  const out = [];
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.toml')) continue;
    const id = e.name.slice(0, -5);
    const full = path.join(peersDir, e.name);
    const txt = readCachedText(full) || '';
    const p = parseSimpleToml(txt);
    const info = (p.info && typeof p.info === 'object') ? p.info : {};
    let mtime = null;
    try { mtime = fs.statSync(full).mtime.toISOString(); } catch { /* bỏ qua */ }
    out.push({
      id,
      alias: String(p.alias || info.alias || '').trim(),
      hostname: String(info.hostname || p.hostname || '').trim(),
      username: String(info.username || p.username || '').trim(),
      platform: String(info.platform || p.platform || '').trim(),
      favorite: favSet.has(id),
      lastUpdated: mtime,
    });
  }
  out.sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.id.localeCompare(b.id));
  return out;
}

function evaluateUnattended({ serviceInstalled, serviceRunning, config }) {
  const c = config || {};
  const missing = [];
  if (!serviceInstalled) missing.push('Chưa cài RustDesk Windows Service (cần cài để chạy nền 24/7 & vượt màn hình khóa Windows)');
  else if (!serviceRunning) missing.push('RustDesk Windows Service chưa ở trạng thái Running');
  if (!c.permanentPasswordSet) missing.push('Chưa đặt Mật khẩu cố định (Permanent Password)');
  const approveOk = c.approveMode === 'password';
  // Trong RustDesk, khi đã đặt mật khẩu cố định + approve-mode = password, cả mặc định (''), use-both-passwords và use-permanent-password đều nhận mật khẩu cố định mà không hỏi bấm Accept
  const verifyOk = !c.verificationMethod || c.verificationMethod === 'use-permanent-password' || c.verificationMethod === 'use-both-passwords';
  if (!approveOk) missing.push('Chưa đặt approve-mode = password (nên vẫn hỏi bấm Accept trên PC)');
  if (!verifyOk) missing.push('verification-method đang tắt mật khẩu cố định (' + c.verificationMethod + ')');
  return {
    ready: missing.length === 0,
    serviceInstalled: !!serviceInstalled,
    serviceRunning: !!serviceRunning,
    permanentPasswordSet: !!c.permanentPasswordSet,
    approveMode: c.approveMode || '(mặc định)',
    verificationMethod: c.verificationMethod || '(mặc định)',
    directServer: !!c.directServer,
    lanDiscovery: !!c.lanDiscovery,
    missing,
  };
}

function validatePeerId(raw) {
  const id = String(raw || '').trim();
  if (!id || id.startsWith('-') || !/^[A-Za-z0-9._:-]{4,64}$/.test(id)) {
    throw new Error('ID RustDesk hoặc địa chỉ IP không hợp lệ (chỉ gồm chữ, số, dấu chấm, dấu gạch, dấu hai chấm, dài 4–64 ký tự).');
  }
  return id;
}

function resolveRustDeskExe() {
  const candidates = [
    INSTALLED_EXE,
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'RustDesk', 'rustdesk.exe'),
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'RustDesk', 'rustdesk.exe'),
  ];
  return candidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || '';
}

function queryWindowsService() {
  if (process.platform !== 'win32') return { installed: false, running: false, status: 'unsupported' };
  try {
    const out = execFileSync('sc.exe', ['query', 'RustDesk'], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
    const running = /STATE\s*:\s*\d+\s+RUNNING/i.test(out);
    const m = /STATE\s*:\s*\d+\s+(\w+)/i.exec(out);
    return { installed: true, running, status: m ? m[1] : 'UNKNOWN' };
  } catch {
    return { installed: false, running: false, status: 'NOT_INSTALLED' };
  }
}

function isRustDeskProcessRunning() {
  if (process.platform !== 'win32') return false;
  try {
    const out = execFileSync('tasklist.exe', ['/FI', 'IMAGENAME eq rustdesk.exe', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
    return /rustdesk\.exe/i.test(out);
  } catch {
    return false;
  }
}

function queryMachineId(exePath) {
  if (!exePath) return '';
  try {
    const out = execFileSync(exePath, ['--get-id'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    const lines = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    return lines[lines.length - 1] || '';
  } catch {
    return '';
  }
}

function getSystemStatus() {
  const exePath = resolveRustDeskExe();
  const installed = fs.existsSync(INSTALLED_EXE);
  const service = queryWindowsService();
  const running = isRustDeskProcessRunning();
  const userCfg = inspectConfigDir(USER_CONFIG_DIR);
  const svcCfg = service.installed ? inspectConfigDir(SERVICE_CONFIG_DIR) : null;
  const mergedCfg = {
    ...userCfg,
    permanentPasswordSet: Boolean(svcCfg?.permanentPasswordSet || userCfg.permanentPasswordSet),
    approveMode: svcCfg?.approveMode || userCfg.approveMode,
    verificationMethod: svcCfg?.verificationMethod || userCfg.verificationMethod,
    directServer: Boolean(svcCfg?.directServer || userCfg.directServer),
    lanDiscovery: Boolean(svcCfg?.lanDiscovery || userCfg.lanDiscovery),
    lanIp: svcCfg?.lanIp || userCfg.lanIp,
    rendezvousServer: svcCfg?.rendezvousServer || userCfg.rendezvousServer,
  };
  const id = queryMachineId(exePath);
  const unattended = evaluateUnattended({
    serviceInstalled: service.installed,
    serviceRunning: service.running,
    config: mergedCfg,
  });

  return {
    installed,
    exePath,
    running,
    id,
    lanIp: mergedCfg.lanIp,
    rendezvousServer: mergedCfg.rendezvousServer,
    service,
    unattended,
    setupScript: SETUP_SCRIPT,
  };
}

const TOOLS = [
  {
    name: 'rustdesk_status',
    description: 'Kiểm tra trạng thái RustDesk trên máy: ID kết nối, IP LAN, trạng thái Windows Service và chế độ không hỏi lại (Unattended Access). Không bao giờ trả mật khẩu hay khoá bí mật.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'rustdesk_peers',
    description: 'Liệt kê các máy tính / thiết bị đã lưu và mục yêu thích trong RustDesk (đã loại bỏ hoàn toàn mật khẩu).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'rustdesk_connect',
    description: 'Mở phiên kết nối RustDesk từ máy tính này sang thiết bị đích bằng ID hoặc IP LAN.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'ID RustDesk hoặc IP:port của máy đích' },
        mode: { type: 'string', enum: ['connect', 'file-transfer', 'view-camera'], description: 'Chế độ kết nối (mặc định: connect)' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'rustdesk_open',
    description: 'Mở giao diện ứng dụng RustDesk trên máy tính.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'rustdesk_setup_unattended',
    description: 'Mở trình thiết lập 1 chạm (UAC chính thức của Windows) để cài RustDesk Service + tự sinh & đặt mật khẩu cố định cho iPhone/Android vào thẳng không hỏi lại.',
    inputSchema: {
      type: 'object',
      properties: {
        launch: { type: 'boolean', description: 'Đặt true để bật hộp thoại UAC chính thức cho người dùng bấm Yes 1 chạm; mặc định false chỉ trả hướng dẫn & trạng thái.' },
        autoPassword: { type: 'boolean', description: 'Mặc định true: tự sinh mật khẩu cố định mạnh ngẫu nhiên (không cần gõ phím) và hiện trên cửa sổ máy chủ.' },
      },
      additionalProperties: false,
    },
  },
];

async function callTool(name, args = {}) {
  if (name === 'rustdesk_status') {
    return getSystemStatus();
  }
  if (name === 'rustdesk_peers') {
    return { peers: listPeersInDir(USER_CONFIG_DIR) };
  }
  if (name === 'rustdesk_open') {
    const exe = resolveRustDeskExe();
    if (!exe) throw new Error('Chưa tìm thấy rustdesk.exe trên máy.');
    spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    return { ok: true, launched: exe };
  }
  if (name === 'rustdesk_connect') {
    const exe = resolveRustDeskExe();
    if (!exe) throw new Error('Chưa tìm thấy rustdesk.exe trên máy.');
    const peerId = validatePeerId(args.id);
    const flagMap = { connect: '--connect', 'file-transfer': '--file-transfer', 'view-camera': '--view-camera' };
    const flag = flagMap[args.mode || 'connect'] || '--connect';
    spawn(exe, [flag, peerId], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    return { ok: true, exe, flag, id: peerId };
  }
  if (name === 'rustdesk_setup_unattended') {
    const st = getSystemStatus();
    if (!args.launch) {
      return {
        launched: false,
        script: SETUP_SCRIPT,
        unattended: st.unattended,
        note: 'Gọi lại với launch:true để bật hộp thoại UAC chính thức (người dùng chỉ bấm Yes 1 chạm, tự sinh mật khẩu cố định không cần gõ phím).',
      };
    }
    if (!fs.existsSync(SETUP_SCRIPT)) throw new Error('Không tìm thấy script thiết lập: ' + SETUP_SCRIPT);
    const autoPw = args.autoPassword !== false;
    // PowerShell 5.1 Start-Process nối mảng -ArgumentList không tự bọc ngoặc kép cho đường dẫn có dấu cách ("CLAUDE CURSO LUAN") -> bắt buộc bọc sẵn \"...\"
    const quotedScript = `"${SETUP_SCRIPT.replace(/"/g, '\\"')}"`;
    const cliLine = `-NoProfile -STA -ExecutionPolicy Bypass -File ${quotedScript}${autoPw ? ' -AutoPassword' : ''}`;
    const psSingleQuoted = `'${cliLine.replace(/'/g, "''")}'`;
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList ${psSingleQuoted}`,
    ], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
    return {
      launched: true,
      autoPassword: autoPw,
      script: SETUP_SCRIPT,
      note: 'Người dùng đã xác nhận hộp thoại UAC — cửa sổ thiết lập đang tự động hoàn tất cấu hình và hiển thị ID + Mật khẩu cố định trên màn hình.',
    };
  }
  throw new Error(`Không có công cụ: ${name}`);
}

function startStdioServer() {
  const send = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  const textRes = (t, isError = false) => ({
    content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t) }],
    ...(isError ? { isError: true } : {}),
  });

  async function onMessage(m) {
    const { id, method, params } = m;
    if (method === 'initialize') {
      return {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'rustdesk', version: '1.0.0' },
      };
    }
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: TOOLS };
    if (method === 'tools/call') {
      try {
        return textRes(await callTool(params?.name, params?.arguments || {}));
      } catch (e) {
        return textRes(e?.message || String(e), true);
      }
    }
    if (id !== undefined) throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
    return undefined;
  }

  const rl = readline.createInterface({ input: process.stdin });
  let pending = 0;
  let closing = false;
  const maybeExit = () => { if (closing && !pending) process.exit(0); };

  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let m;
    try { m = JSON.parse(line); } catch { return; }
    pending++;
    try {
      const res = await onMessage(m);
      if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: res });
    } catch (e) {
      if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code: e.code || -32000, message: e.message || String(e) } });
    } finally {
      pending--;
      maybeExit();
    }
  });
  rl.on('close', () => { closing = true; maybeExit(); });
}

if (require.main === module) {
  startStdioServer();
}

module.exports = {
  inspectConfigDir,
  listPeersInDir,
  evaluateUnattended,
  validatePeerId,
  getSystemStatus,
  callTool,
  TOOLS,
};
