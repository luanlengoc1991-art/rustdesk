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
const DEFAULT_DEVICES_FILE = path.join(__dirname, 'devices.json');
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
    const opts = (p.options && typeof p.options === 'object') ? p.options : {};
    const info = (p.info && typeof p.info === 'object') ? p.info : {};
    let mtime = null;
    try { mtime = fs.statSync(full).mtime.toISOString(); } catch { /* bỏ qua */ }
    out.push({
      id,
      alias: String(opts.alias || p.alias || info.alias || '').trim(),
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

function tomlSingleQuote(val) {
  return `'${String(val ?? '').replace(/[\r\n]/g, ' ').replace(/'/g, "''")}'`;
}

function writeAtomicUtf8(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
  textCache.delete(filePath);
}

function upsertTomlSectionKeys(rawText, sectionName, kvPairs) {
  const entries = Object.entries(kvPairs).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '');
  if (!entries.length) return rawText;

  const lines = String(rawText || '').length ? String(rawText).split(/\r?\n/) : [];
  const header = `[${sectionName}]`;
  let secStart = -1;
  let secEnd = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === header) {
      secStart = i;
      for (let j = i + 1; j < lines.length; j++) {
        if (/^\[[^\]]+\]$/.test(lines[j].trim())) {
          secEnd = j;
          break;
        }
      }
      break;
    }
  }

  if (secStart === -1) {
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('');
    lines.push(header);
    for (const [k, v] of entries) {
      lines.push(`${k} = ${tomlSingleQuote(v)}`);
    }
  } else {
    for (const [k, v] of entries) {
      const keyRe = new RegExp(`^\\s*${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=`);
      let replaced = false;
      for (let i = secStart + 1; i < secEnd; i++) {
        if (keyRe.test(lines[i])) {
          lines[i] = `${k} = ${tomlSingleQuote(v)}`;
          replaced = true;
          break;
        }
      }
      if (!replaced) {
        lines.splice(secStart + 1, 0, `${k} = ${tomlSingleQuote(v)}`);
        secEnd++;
      }
    }
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

function upsertFavInLocalToml(localTomlPath, peerId, favorite = true) {
  const existing = fs.existsSync(localTomlPath) ? fs.readFileSync(localTomlPath, 'utf8').replace(/^\uFEFF/, '') : '';
  const favMatch = /^fav\s*=\s*\[([\s\S]*?)\]/m.exec(existing);
  let favList = [];
  if (favMatch) {
    favList = favMatch[1]
      .split(',')
      .map((s) => unquoteToml(s))
      .filter(Boolean);
  }
  const set = new Set(favList);
  if (favorite) set.add(peerId);
  else set.delete(peerId);
  const formattedFav = `fav = [${Array.from(set).map(tomlSingleQuote).join(', ')}]`;

  let updated;
  if (favMatch) {
    updated = existing.replace(/^fav\s*=\s*\[[\s\S]*?\]/m, formattedFav);
  } else if (existing.trim()) {
    const firstSec = existing.search(/^\[[^\]]+\]/m);
    if (firstSec === 0) {
      updated = `${formattedFav}\n\n${existing}`;
    } else if (firstSec > 0) {
      updated = `${existing.slice(0, firstSec).trimEnd()}\n${formattedFav}\n\n${existing.slice(firstSec)}`;
    } else {
      updated = `${existing.trimEnd()}\n${formattedFav}\n`;
    }
  } else {
    updated = `remote_id = ''\n${formattedFav}\n`;
  }
  writeAtomicUtf8(localTomlPath, `${updated.trimEnd()}\n`);
  return Array.from(set);
}

function upsertPeerFavorite(configDir, { id, alias = '', hostname = '', platform = 'Windows', favorite = true } = {}) {
  const peerId = validatePeerId(id);
  const peersDir = path.join(configDir, 'peers');
  fs.mkdirSync(peersDir, { recursive: true });
  const peerFile = path.join(peersDir, `${peerId}.toml`);
  let txt = fs.existsSync(peerFile) ? fs.readFileSync(peerFile, 'utf8').replace(/^\uFEFF/, '') : '';

  if (alias) {
    txt = upsertTomlSectionKeys(txt, 'options', { alias: String(alias).trim() });
  }
  if (hostname || platform) {
    txt = upsertTomlSectionKeys(txt, 'info', {
      hostname: hostname ? String(hostname).trim() : undefined,
      platform: platform ? String(platform).trim() : undefined,
    });
  }
  if (!txt.trim()) {
    txt = `[info]\nplatform = ${tomlSingleQuote(platform || 'Windows')}\n`;
  }
  writeAtomicUtf8(peerFile, txt);

  const localTomlPath = path.join(configDir, 'RustDesk_local.toml');
  const fav = upsertFavInLocalToml(localTomlPath, peerId, favorite !== false);
  return { id: peerId, alias: String(alias || '').trim(), hostname: String(hostname || '').trim(), favorite: fav.includes(peerId), peerFile };
}

function loadDevicesRegistry(devicesFile = DEFAULT_DEVICES_FILE) {
  const fallback = {
    devices: {
      office: { role: 'office', alias: 'Máy Công Ty - ALPHA Luân', id: '39765282', hostname: 'DESKTOP-ARH78EU', updatedAt: '' },
      home: { role: 'home', alias: 'Máy Nhà - Luân', id: '', hostname: '', updatedAt: '' },
    },
  };
  if (!fs.existsSync(devicesFile)) return fallback;
  try {
    const parsed = JSON.parse(fs.readFileSync(devicesFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || typeof parsed.devices !== 'object') return fallback;
    return parsed;
  } catch {
    return fallback;
  }
}

function saveDevicesRegistry(devicesFile, registry) {
  const cleanDevices = {};
  for (const [k, v] of Object.entries(registry?.devices || {})) {
    if (!v || typeof v !== 'object') continue;
    const role = String(v.role || k).trim();
    const rawId = String(v.id || '').trim();
    cleanDevices[role] = {
      role,
      alias: String(v.alias || '').trim(),
      id: rawId ? validatePeerId(rawId) : '',
      hostname: String(v.hostname || '').trim(),
      updatedAt: String(v.updatedAt || '').trim(),
    };
  }
  writeAtomicUtf8(devicesFile, `${JSON.stringify({ devices: cleanDevices }, null, 2)}\n`);
  return { devices: cleanDevices };
}

function detectSelfRole(regDevices, { selfRole, selfId, selfHostname }) {
  if (selfRole && String(selfRole).trim()) return String(selfRole).trim();
  for (const [role, info] of Object.entries(regDevices)) {
    if (selfId && info?.id && info.id === selfId) return role;
  }
  for (const [role, info] of Object.entries(regDevices)) {
    if (selfHostname && info?.hostname && info.hostname.toUpperCase() === selfHostname.toUpperCase()) return role;
  }
  if (selfId === '39765282' || String(selfHostname || '').toUpperCase() === 'DESKTOP-ARH78EU') return 'office';
  return 'home';
}

function syncMeshDevices({
  configDir = USER_CONFIG_DIR,
  devicesFile = DEFAULT_DEVICES_FILE,
  selfId = '',
  selfHostname = os.hostname(),
  selfRole = '',
  selfAlias = '',
} = {}) {
  const exe = resolveRustDeskExe();
  const resolvedId = String(selfId || queryMachineId(exe) || '').trim();
  const reg = loadDevicesRegistry(devicesFile);
  const role = detectSelfRole(reg.devices, { selfRole, selfId: resolvedId, selfHostname });
  const existingEntry = reg.devices[role] || {};
  const defaultAlias = role === 'office' ? 'Máy Công Ty - ALPHA Luân' : (role === 'home' ? 'Máy Nhà - Luân' : role);

  if (resolvedId) {
    validatePeerId(resolvedId);
    reg.devices[role] = {
      role,
      alias: String(selfAlias || existingEntry.alias || defaultAlias).trim(),
      id: resolvedId,
      hostname: String(selfHostname || existingEntry.hostname || '').trim(),
      updatedAt: new Date().toISOString(),
    };
    saveDevicesRegistry(devicesFile, reg);
  }

  const pinnedPeers = [];
  for (const [otherRole, info] of Object.entries(reg.devices)) {
    if (!info || !info.id) continue;
    if (resolvedId && info.id === resolvedId) continue;
    if (!resolvedId && otherRole === role) continue;
    const pinned = upsertPeerFavorite(configDir, {
      id: info.id,
      alias: info.alias || otherRole,
      hostname: info.hostname || '',
      platform: 'Windows',
      favorite: true,
    });
    pinnedPeers.push({ role: otherRole, ...pinned });
  }

  return {
    selfRole: role,
    selfId: resolvedId,
    devicesFile,
    devices: reg.devices,
    pinnedPeers,
  };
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
    description: 'Mở trình thiết lập 1 chạm (UAC chính thức của Windows) để cài RustDesk Service + tự sinh & đặt mật khẩu cố định cho iPhone/Android và máy tính khác vào thẳng không hỏi lại.',
    inputSchema: {
      type: 'object',
      properties: {
        launch: { type: 'boolean', description: 'Đặt true để bật hộp thoại UAC chính thức cho người dùng bấm Yes 1 chạm; mặc định false chỉ trả hướng dẫn & trạng thái.' },
        autoPassword: { type: 'boolean', description: 'Mặc định true: tự sinh mật khẩu cố định mạnh ngẫu nhiên (không cần gõ phím) và hiện trên cửa sổ máy chủ.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'rustdesk_save_peer',
    description: 'Lưu và ghim thiết bị (ví dụ Máy Nhà hoặc Máy Công Ty) vào mục Yêu thích (Favorites) của RustDesk kèm tên gợi nhớ (alias), bảo toàn mật khẩu đã nhớ trên máy và tuyệt đối không nhận/lưu mật khẩu qua MCP.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'ID RustDesk của máy cần lưu (ví dụ ID Máy Nhà hoặc 39765282)' },
        alias: { type: 'string', description: 'Tên hiển thị trên thẻ RustDesk (ví dụ: Máy Nhà - Luân)' },
        role: { type: 'string', enum: ['home', 'office'], description: 'Tuỳ chọn: lưu luôn ID công khai vào sổ thiết bị chung (home hoặc office) để đồng bộ 2 chiều qua Bridge' },
        hostname: { type: 'string', description: 'Tuỳ chọn: tên máy Windows' },
        favorite: { type: 'boolean', description: 'Mặc định true: ghim lên tab Yêu thích' },
      },
      required: ['id', 'alias'],
      additionalProperties: false,
    },
  },
  {
    name: 'rustdesk_sync_mesh',
    description: 'Đồng bộ 2 chiều danh bạ Máy Công Ty <-> Máy Nhà từ mcp/devices.json: tự đăng ký ID công khai của máy hiện tại và ghim tất cả các máy còn lại vào Yêu thích (Favorites) của RustDesk.',
    inputSchema: {
      type: 'object',
      properties: {
        role: { type: 'string', enum: ['home', 'office'], description: 'Tuỳ chọn: chỉ định vai trò của máy hiện tại (home hoặc office)' },
        alias: { type: 'string', description: 'Tuỳ chọn: tên hiển thị của máy hiện tại' },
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
  if (name === 'rustdesk_save_peer') {
    const saved = upsertPeerFavorite(USER_CONFIG_DIR, {
      id: args.id,
      alias: args.alias,
      hostname: args.hostname || '',
      platform: 'Windows',
      favorite: args.favorite !== false,
    });
    if (args.role) {
      const reg = loadDevicesRegistry(DEFAULT_DEVICES_FILE);
      reg.devices[args.role] = {
        role: args.role,
        alias: String(args.alias || reg.devices[args.role]?.alias || args.role).trim(),
        id: saved.id,
        hostname: String(args.hostname || reg.devices[args.role]?.hostname || '').trim(),
        updatedAt: new Date().toISOString(),
      };
      saveDevicesRegistry(DEFAULT_DEVICES_FILE, reg);
    }
    return { ok: true, peer: saved };
  }
  if (name === 'rustdesk_sync_mesh') {
    return syncMeshDevices({
      configDir: USER_CONFIG_DIR,
      devicesFile: DEFAULT_DEVICES_FILE,
      selfRole: args.role || '',
      selfAlias: args.alias || '',
    });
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
  const argv = process.argv.slice(2);
  if (argv.includes('--sync-mesh')) {
    const roleIdx = argv.indexOf('--role');
    const role = roleIdx >= 0 ? (argv[roleIdx + 1] || '') : '';
    const res = syncMeshDevices({ selfRole: role });
    console.log(JSON.stringify(res, null, 2));
  } else if (argv[0] === '--save-peer' && argv[1]) {
    const id = argv[1];
    const alias = argv[2] || 'Máy Nhà - Luân';
    const role = argv[3] || '';
    callTool('rustdesk_save_peer', { id, alias, ...(role ? { role } : {}) })
      .then((r) => console.log(JSON.stringify(r, null, 2)))
      .catch((e) => { console.error(e.message); process.exit(1); });
  } else {
    startStdioServer();
  }
}

module.exports = {
  inspectConfigDir,
  listPeersInDir,
  upsertPeerFavorite,
  loadDevicesRegistry,
  saveDevicesRegistry,
  syncMeshDevices,
  evaluateUnattended,
  validatePeerId,
  getSystemStatus,
  callTool,
  TOOLS,
};
