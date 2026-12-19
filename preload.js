// preload.js — 密码库数据层（CommonJS，运行在 uTools 的 Node 上下文）
//
// 数据通道：先 `bw unlock` 拿会话，再在 127.0.0.1 起一个 `bw serve`，
// 走它自己的 HTTP 接口读写全量字段（比反复起 CLI 快两个数量级）。
//
// 安全边界（按 uTools 插件自查规范）：
//   * 不下载任何外部二进制；bw.exe 由用户自行安装，启动时只对候选逐一验签后才绑定和执行；
//   * 主密码 / API Key 不落明文：优先 Electron safeStorage（系统钥匙串），
//     退化为 Windows DPAPI（当前用户）；文件保持 0600；
//   * 解锁会话只放内存，不写盘；
//   * bw serve 空闲 5 分钟后自动 lock 并回收进程。
const { execFile, execFileSync, spawn } = require('node:child_process');
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const crypto = require('node:crypto');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const HOME = os.homedir();
const DATA_DIR = path.join(HOME, '.utools-vault');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const LEGACY_CACHE_FILE = path.join(DATA_DIR, 'cache.json');
const RUNTIME_FILE = path.join(DATA_DIR, 'runtime.json');
const MANAGED_CA_FILE = path.join(DATA_DIR, 'trusted-ca.pem');
const SYSTEM_ROOT = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
const POWERSHELL = path.join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const CERTUTIL = path.join(SYSTEM_ROOT, 'System32', 'certutil.exe');
const TASKKILL = path.join(SYSTEM_ROOT, 'System32', 'taskkill.exe');

const HOST = '127.0.0.1';
const PORTS = [18089, 18090, 18091, 18092];
const MAX_BUFFER = 256 * 1024 * 1024;
const IDLE_LOCK_MS = 5 * 60 * 1000;
const OUT_GRACE_MS = 60 * 1000;
const CA_PENDING_TTL_MS = 5 * 60 * 1000;
const CA_MAX_BYTES = 128 * 1024;

const DOWNLOAD_PAGE = 'https://github.com/bitwarden/cli/releases/latest';

let session = null;
let sessionAt = 0;
let serve = null; // { port, child, token }
let runtimePwd = ''; // 仅本次插件进程存活的主密码（绝不写盘）
let runtimeApiKey = ''; // 仅本次插件进程存活的 API Key（绝不写盘）
let idleTimer = null;
let outTimer = null;
let encryptProbe = null;
let lastCredentialFallback = false;
let pendingCa = null; // { id, raw, x509, info, selectedAt }
let autoConfigPromise = null;
let autoConfigRun = 0;
let autoConfigStatus = {
  phase: 'idle',
  running: false,
  ok: null,
  message: '尚未开始自动识别',
  startedAt: 0,
  finishedAt: 0,
  updatedAt: 0,
  cli: { status: 'idle', stage: '', message: '尚未检查本机 Bitwarden CLI', candidate: '', index: 0, total: 0, path: '', version: '', signer: '', sha256: '', error: '', updatedAt: 0 },
  ca: { status: 'idle', message: '尚未检查本机 CA 证书', path: '', source: '', fingerprintSha256: '', error: '', updatedAt: 0 },
};
const lockListeners = new Set();

/* ---------------- 系统加密（只允许 safeStorage / Windows DPAPI） ---------------- */

let safeStorage = null;
try {
  // uTools 跑在 Electron 里；拿不到就退到 DPAPI
  const electron = require('electron');
  if (electron && electron.safeStorage && electron.safeStorage.isEncryptionAvailable()) {
    safeStorage = electron.safeStorage;
  }
} catch (_) {}

const PS_PROTECT =
  "$b=[Console]::In.ReadToEnd(); $s=ConvertTo-SecureString -String $b -AsPlainText -Force; ConvertFrom-SecureString -SecureString $s";
const PS_UNPROTECT =
  "$h=[Console]::In.ReadToEnd(); $s=ConvertTo-SecureString -String $h; $b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)";

// Node 可能继承 PowerShell 7 的模块路径；Windows PowerShell 5.1 带着它会加载错版本模块。
// 所有系统 PowerShell 子进程都清除该变量，让它使用自身的系统模块目录。
function powershellEnv(extra) {
  const env = Object.assign({}, process.env, extra || {});
  for (const key of Object.keys(env)) {
    if (/^(PSModulePath|PSHOME)$/i.test(key)) delete env[key];
  }
  return env;
}

function dpapi(text, protect) {
  if (process.platform !== 'win32') return '';
  try {
    const out = execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', protect ? PS_PROTECT : PS_UNPROTECT], {
      input: text,
      env: powershellEnv(),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
    });
    return (out || '').trim();
  } catch (_) {
    return '';
  }
}

function isEncryptedBlob(blob) {
  return !!(blob && typeof blob === 'object' && typeof blob.data === 'string' && blob.data &&
    (blob.enc === 'safe-storage' || blob.enc === 'dpapi'));
}

// 返回 { enc, data } | null；加密不可用时绝不退化为明文
function seal(text) {
  const value = String(text == null ? '' : text);
  if (!value) return null;
  if (safeStorage) {
    try {
      return { enc: 'safe-storage', data: safeStorage.encryptString(value).toString('base64') };
    } catch (_) {}
  }
  const hex = dpapi(value, true);
  if (hex) return { enc: 'dpapi', data: hex };
  return null;
}

function unseal(blob) {
  if (!isEncryptedBlob(blob)) return '';
  try {
    if (blob.enc === 'safe-storage' && safeStorage) {
      return safeStorage.decryptString(Buffer.from(blob.data, 'base64'));
    }
    if (blob.enc === 'dpapi') return dpapi(String(blob.data), false);
  } catch (_) {}
  return '';
}

function canEncrypt() {
  if (encryptProbe !== null) return encryptProbe;
  const sample = 'utools-vault-encryption-probe-' + process.pid;
  const blob = seal(sample);
  encryptProbe = !!(blob && unseal(blob) === sample);
  return encryptProbe;
}

/* ---------------- 配置 ---------------- */

const DEFAULTS = {
  serverUrl: '',
  email: '',
  clientId: '',
  cliPath: '',
  cliHash: '',
  caPath: '',
  rememberPassword: false,
  theme: 'system',
};

function purgeLegacyCache() {
  try { fs.rmSync(LEGACY_CACHE_FILE, { force: true }); } catch (_) {}
}
function scrubLegacyRuntimeSecrets() {
  try {
    if (!fs.existsSync(RUNTIME_FILE)) return;
    const rt = JSON.parse(fs.readFileSync(RUNTIME_FILE, 'utf8').replace(/^\uFEFF/, ''));
    if (!rt || typeof rt !== 'object' || Array.isArray(rt)) return;
    if (!Object.prototype.hasOwnProperty.call(rt, 'token') && !Object.prototype.hasOwnProperty.call(rt, 'tokenAt')) return;
    delete rt.token;
    delete rt.tokenAt;
    fs.writeFileSync(RUNTIME_FILE, JSON.stringify(rt), { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(RUNTIME_FILE, 0o600); } catch (_) {}
  } catch (_) {}
}
purgeLegacyCache();
scrubLegacyRuntimeSecrets();

function readRuntime() {
  try {
    return JSON.parse(fs.readFileSync(RUNTIME_FILE, 'utf8').replace(/^\uFEFF/, '')) || {};
  } catch (_) {
    return {};
  }
}

function writeRuntime(patch) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const next = Object.assign({}, readRuntime(), patch || {});
    // 会话 token 永不落盘
    delete next.token;
    delete next.tokenAt;
    fs.writeFileSync(RUNTIME_FILE, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(RUNTIME_FILE, 0o600); } catch (_) {}
  } catch (_) {}
}

// 读配置的同时清洗历史明文：能用当前系统加密迁移就迁移，否则丢弃，不把明文留给下一轮。
function readSettings() {
  let obj = {};
  try {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const k of Object.keys(parsed)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        obj[k] = parsed[k];
      }
    }
  } catch (_) {}
  const cur = Object.assign({}, DEFAULTS, obj);
  let dirty = false;
  const secret = {};
  const oldSecret = obj.secret && typeof obj.secret === 'object' && !Array.isArray(obj.secret) ? obj.secret : null;

  for (const key of ['master', 'apiKey']) {
    const raw = oldSecret ? oldSecret[key] : undefined;
    if (isEncryptedBlob(raw)) {
      secret[key] = raw;
    } else if (raw !== undefined) {
      dirty = true;
      if (raw && typeof raw === 'object' && typeof raw.data === 'string' && raw.data) {
        const migrated = seal(raw.data);
        if (migrated) secret[key] = migrated;
      }
    }
  }

  // 很老版本把账号凭据直接写在顶层；只在能加密时迁移，否则删除。
  for (const [field, key] of [['masterPassword', 'master'], ['clientSecret', 'apiKey']]) {
    if (Object.prototype.hasOwnProperty.call(obj, field)) {
      dirty = true;
      const value = obj[field];
      if (typeof value === 'string' && value) {
        const migrated = seal(value);
        if (migrated) secret[key] = migrated;
      }
    }
  }

  if (Object.keys(secret).length) cur.secret = secret;
  else delete cur.secret;
  delete cur.masterPassword;
  delete cur.clientSecret;

  if (cur.rememberPassword && !canEncrypt()) {
    cur.rememberPassword = false;
    dirty = true;
  }
  if (cur.rememberPassword && !secret.master && !secret.apiKey) {
    cur.rememberPassword = false;
    dirty = true;
  }
  // 旧版的 CLI 路径没有经过新选择流程与文件完整性绑定；清除后需重新通过原生对话框选定。
  if (cur.cliPath && !/^[a-f0-9]{64}$/i.test(cur.cliHash || '')) {
    cur.cliPath = '';
    cur.cliHash = '';
    dirty = true;
  }
  // 旧版可手填任意 CA 路径；只接受新流程确认后复制到托管位置的证书。
  if (cur.caPath && cur.caPath !== MANAGED_CA_FILE) {
    cur.caPath = '';
    dirty = true;
  }
  if (dirty) {
    try { writeSettingsFile(cur); } catch (_) {}
  }
  return cur;
}

// 最后一道落盘闸门：不论调用方拼出什么，只允许加密后的已知凭据字段进入磁盘。
function writeSettingsFile(next) {
  const out = Object.assign({}, next || {});
  delete out.masterPassword;
  delete out.clientSecret;
  delete out.token;
  delete out.tokenAt;
  const clean = {};
  const rawSecret = out.secret && typeof out.secret === 'object' ? out.secret : null;
  if (rawSecret) {
    for (const key of ['master', 'apiKey']) {
      if (isEncryptedBlob(rawSecret[key])) clean[key] = { enc: rawSecret[key].enc, data: rawSecret[key].data };
    }
  }
  if (Object.keys(clean).length) out.secret = clean;
  else delete out.secret;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const body = JSON.stringify(out, null, 2);
  fs.writeFileSync(SETTINGS_FILE, body, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(SETTINGS_FILE, 0o600); } catch (_) {}
  return out;
}

function secretOf(key) {
  const s = readSettings();
  if (!s.rememberPassword) return '';
  const blob = s.secret && s.secret[key];
  return isEncryptedBlob(blob) ? unseal(blob) : '';
}

function stopServe() {
  if (serve && serve.child) killTree(serve.child);
  serve = null;
  session = null;
  sessionAt = 0;
}

function clearRuntimeSecrets() {
  runtimePwd = '';
  runtimeApiKey = '';
  pendingCa = null;
  iconMem.clear();
  iconFail.clear();
}

function saveSettingsInternal(patch, opts) {
  const options = opts || {};
  lastCredentialFallback = false;
  const cur = readSettings();
  const p = patch && typeof patch === 'object' ? patch : {};
  const next = Object.assign({}, cur);
  delete next.secret;
  const secret = {};
  for (const key of ['master', 'apiKey']) {
    if (isEncryptedBlob(cur.secret && cur.secret[key])) secret[key] = cur.secret[key];
  }
  const encrypted = canEncrypt();

  if (Object.prototype.hasOwnProperty.call(p, 'serverUrl')) {
    const raw = String(p.serverUrl == null ? '' : p.serverUrl).trim().replace(/\/+$/, '');
    if (raw) {
      let u;
      try { u = new URL(raw); } catch (_) { throw new Error('服务端地址格式不正确'); }
      if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.search || u.hash) {
        throw new Error('服务端地址只支持 http/https，且不能包含认证信息、查询参数或片段');
      }
      next.serverUrl = u.href.replace(/\/+$/, '');
    } else next.serverUrl = '';
  }
  if (Object.prototype.hasOwnProperty.call(p, 'email')) next.email = String(p.email == null ? '' : p.email).trim();
  if (Object.prototype.hasOwnProperty.call(p, 'clientId')) next.clientId = String(p.clientId == null ? '' : p.clientId).trim();
  if (Object.prototype.hasOwnProperty.call(p, 'theme')) {
    next.theme = ['system', 'light', 'dark'].indexOf(p.theme) >= 0 ? p.theme : 'system';
  }
  if (Object.prototype.hasOwnProperty.call(p, 'rememberPassword')) next.rememberPassword = !!p.rememberPassword;
  if (options.allowCli && Object.prototype.hasOwnProperty.call(p, 'cliPath')) {
    const bin = String(p.cliPath || '');
    if (bin && !/\.exe$/i.test(bin)) throw new Error('Bitwarden CLI 只接受 bw.exe');
    next.cliPath = bin;
    next.cliHash = /^[a-f0-9]{64}$/i.test(String(p.cliHash || '')) ? String(p.cliHash).toLowerCase() : '';
  }
  if (options.allowCa && Object.prototype.hasOwnProperty.call(p, 'caPath')) next.caPath = String(p.caPath || '');

  let remember = !!next.rememberPassword;
  const hasNewPwd = typeof p.masterPassword === 'string' && p.masterPassword !== '';
  const hasNewApi = typeof p.clientSecret === 'string';
  if (hasNewPwd) runtimePwd = p.masterPassword;
  if (hasNewApi) runtimeApiKey = p.clientSecret;

  if (remember && !encrypted) {
    lastCredentialFallback = hasNewPwd || hasNewApi || p.rememberPassword === true;
    remember = false;
  }
  const dropAllPersistence = () => {
    if (isEncryptedBlob(secret.master) && !runtimePwd) runtimePwd = unseal(secret.master) || '';
    if (isEncryptedBlob(secret.apiKey) && !runtimeApiKey) runtimeApiKey = unseal(secret.apiKey) || '';
    delete secret.master;
    delete secret.apiKey;
    remember = false;
  };

  if (!remember) {
    // 取消记住时，先把此前保存的凭据解到内存，供本次会话继续使用，然后清盘。
    if (isEncryptedBlob(secret.master)) {
      const old = unseal(secret.master) || '';
      if (!runtimePwd) runtimePwd = old;
    }
    if (isEncryptedBlob(secret.apiKey)) {
      const old = unseal(secret.apiKey) || '';
      if (!runtimeApiKey) runtimeApiKey = old;
    }
    delete secret.master;
    delete secret.apiKey;
  } else {
    if (hasNewPwd) {
      const blob = seal(p.masterPassword);
      if (blob) secret.master = blob;
      else { lastCredentialFallback = true; dropAllPersistence(); }
    }
    if (remember && !secret.master && runtimePwd) {
      const blob = seal(runtimePwd);
      if (blob) secret.master = blob;
      else { lastCredentialFallback = true; dropAllPersistence(); }
    }
    if (remember && hasNewApi) {
      if (runtimeApiKey) {
        const blob = seal(runtimeApiKey);
        if (blob) secret.apiKey = blob;
        else { lastCredentialFallback = true; dropAllPersistence(); }
      } else delete secret.apiKey;
    }
    if (remember && !secret.apiKey && runtimeApiKey) {
      const blob = seal(runtimeApiKey);
      if (blob) secret.apiKey = blob;
      else { lastCredentialFallback = true; dropAllPersistence(); }
    }
    if (remember && !secret.master && !secret.apiKey) remember = false;
  }

  next.rememberPassword = remember && encrypted;
  if (Object.keys(secret).length) next.secret = secret;
  else delete next.secret;
  writeSettingsFile(next);
  stopServe();
  return next;
}

function saveSettings(patch) {
  return saveSettingsInternal(patch, {});
}

/* ---------------- 网站 favicon（服务端 /icons 接口 + 本地缓存） ----------------
 * 取自密码库条目的网站域名，向用户自己的 Bitwarden / Vaultwarden 服务端请求图标：
 *   GET {serverUrl}/icons/{hostname}/icon.png
 * 不跟随条目里的任意 URL 直连目标站点，也不携带任何登录凭据。
 * 取不到（离线、内网地址超时、无此图标、服务端返回占位图）时不写成功缓存，
 * 界面保留登录条目的默认钥匙图标（其他类型保留类型字符），不留空白。
 */
const ICON_DIR = path.join(DATA_DIR, 'icons');
const ICON_TIMEOUT_MS = 3500;
const ICON_TTL_MS = 30 * 24 * 3600 * 1000;
const ICON_FAIL_TTL_MS = 5000;
const ICON_MAX_BYTES = 512 * 1024;
const ICON_MAX_PARALLEL = 3;
const ICON_MAX_REDIRECTS = 3;

const iconMem = new Map(); // host -> { at, type, dataUrl }
const iconFail = new Map(); // host -> { at, retry }
const iconInflight = new Map(); // host -> Promise
const iconQueue = [];
let iconActive = 0;

// 只接受 http/https 网址里的主机名；裸域名（example.com/path）按 https 处理
function iconHostOf(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    // 已是带协议头的 URL
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(s)) {
    // host:port（域名含点或 localhost）不是协议头，补上 https:// 再解析；
    // mailto: / androidapp: / ssh: 等非网页协议仍然跳过
    const hp = /^([a-z][a-z0-9+.-]*):(\d+)(?:[\/?#]|$)/i.exec(s);
    if (hp && (hp[1].includes('.') || hp[1].toLowerCase() === 'localhost')) s = 'https://' + s;
    else return '';
  } else {
    s = 'https://' + s;
  }
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    let h = u.hostname.toLowerCase();
    if (h.endsWith('.')) h = h.slice(0, -1);
    if (!h || h.length > 253) return '';
    return h;
  } catch (_) {
    return '';
  }
}

function iconFile(host) {
  return path.join(ICON_DIR, crypto.createHash('sha256').update(host).digest('hex') + '.json');
}

function readIconDisk(host) {
  try {
    const file = iconFile(host);
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 800 * 1024) return null;
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!o || o.host !== host) return null;
    if (typeof o.dataUrl !== 'string' || o.dataUrl.length > 700 * 1024) return null;
    if (!/^data:image\/(png|jpeg|gif|x-icon|webp|bmp);base64,[a-z0-9+/=]+$/i.test(o.dataUrl)) return null;
    if (!o.at || !o.type) return null;
    return { at: o.at, type: o.type, dataUrl: o.dataUrl };
  } catch (_) {
    return null;
  }
}

function writeIconDisk(host, rec) {
  try {
    fs.mkdirSync(ICON_DIR, { recursive: true });
    const file = iconFile(host);
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ host, at: rec.at, type: rec.type, dataUrl: rec.dataUrl }), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (_) {}
}

// 按文件头识别真实图片，拒绝把 HTML 错误页 / JSON 当成图标
function sniffIconMime(buf, ctype) {
  if (!buf || buf.length < 6) return '';
  const ct = String(ctype || '').toLowerCase();
  if (/^(text\/|application\/(json|xml|javascript|xhtml))/i.test(ct)) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a) {
    if (buf.length < 24 || buf.toString('ascii', 12, 16) !== 'IHDR') return '';
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    if (!w || !h || w > 512 || h > 512) return '';
    // Vaultwarden 找不到站点时返回内置的 19x19 灰色地球占位图：视为“没有图标”
    if (w === 19 && h === 19 && buf.length < 1024) return '';
    return 'image/png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') return 'image/gif';
  if (buf.length >= 6 && buf.readUInt16LE(0) === 0 && buf.readUInt16LE(2) === 1 && buf.readUInt16LE(4) > 0) return 'image/x-icon';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  return '';
}

function sameIconOrigin(u, origin) {
  return !!(u && origin && (u.protocol === 'https:' || u.protocol === 'http:') &&
    !u.username && !u.password && u.origin === origin);
}

function safeIconOrigin(raw) {
  try {
    const u = new URL(String(raw || ''));
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return '';
    return u.origin;
  } catch (_) {
    return '';
  }
}

function fetchIconReq(u, ca, origin, redirects, deadline) {
  return new Promise((resolve) => {
    if (!sameIconOrigin(u, origin)) return resolve({ kind: 'unsafe' });
    const left = deadline - Date.now();
    if (left <= 0) return resolve({ kind: 'timeout' });
    const mod = u.protocol === 'https:' ? https : http;
    let settled = false;
    let req = null;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      try { if (req) req.destroy(); } catch (_) {}
      finish({ kind: 'timeout' });
    }, left);
    const opts = { method: 'GET', headers: { Accept: 'image/*' }, timeout: left };
    if (u.protocol === 'https:' && ca) opts.ca = ca;
    try {
      req = mod.request(u, opts, (res) => {
        const code = res.statusCode || 0;
        if (code >= 300 && code < 400 && res.headers && res.headers.location && redirects < ICON_MAX_REDIRECTS) {
          let next = null;
          try { next = new URL(String(res.headers.location), u); } catch (_) {}
          res.resume();
          // 重定向只允许留在用户配置的服务器同源；跨源、降级、带凭据一律拒绝。
          if (!sameIconOrigin(next, origin)) return finish({ kind: 'unsafe' });
          settled = true;
          clearTimeout(timer);
          fetchIconReq(next, ca, origin, redirects + 1, deadline).then(resolve);
          return;
        }
        if (code !== 200) {
          res.resume();
          return finish({ kind: code === 404 || code === 204 ? 'notfound' : code >= 500 ? 'network' : 'bad' });
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          if (settled) return;
          size += c.length;
          if (size > ICON_MAX_BYTES) {
            try { res.destroy(); req.destroy(); } catch (_) {}
            finish({ kind: 'toolarge' });
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => finish({ kind: 'ok', buf: Buffer.concat(chunks), ctype: res.headers && res.headers['content-type'] }));
        res.on('error', () => finish({ kind: 'network' }));
        res.on('aborted', () => finish({ kind: 'network' }));
      });
    } catch (_) {
      return finish({ kind: 'bad' });
    }
    req.on('error', (e) => finish({ kind: e && (e.code === 'ETIMEDOUT' || /timeout/i.test(e.message || '')) ? 'timeout' : 'network' }));
    req.on('timeout', () => {
      try { req.destroy(); } catch (_) {}
      finish({ kind: 'timeout' });
    });
    req.end();
  });
}

function iconSlot(fn) {
  return new Promise((resolve) => {
    const run = () => {
      iconActive++;
      Promise.resolve()
        .then(fn)
        .then(resolve, () => resolve({ kind: 'network' }))
        .finally(() => {
          iconActive--;
          const next = iconQueue.shift();
          if (next) next();
        });
    };
    if (iconActive < ICON_MAX_PARALLEL) run();
    else iconQueue.push(run);
  });
}

async function fetchIcon(host, s) {
  let base = null;
  try { base = new URL(s.serverUrl); } catch (_) { return { kind: 'bad' }; }
  if ((base.protocol !== 'https:' && base.protocol !== 'http:') || base.username || base.password) return { kind: 'unsafe' };
  const origin = base.origin;
  let u = null;
  try { u = new URL('/icons/' + encodeURIComponent(host) + '/icon.png', origin); } catch (_) { return { kind: 'bad' }; }
  if (!sameIconOrigin(u, origin)) return { kind: 'unsafe' };
  let ca;
  if (base.protocol === 'https:') {
    try { ca = tls.rootCertificates.slice(); } catch (_) { ca = undefined; }
    if (ca && s.caPath && exists(s.caPath)) {
      try { ca = ca.concat([fs.readFileSync(s.caPath, 'utf8')]); } catch (_) {}
    }
  }
  const deadline = Date.now() + ICON_TIMEOUT_MS;
  const r = await fetchIconReq(u, ca, origin, 0, deadline);
  if (!r || r.kind !== 'ok') return r || { kind: 'bad' };
  const mime = sniffIconMime(r.buf, r.ctype);
  if (!mime) return { kind: 'bad' };
  return { kind: 'ok', type: mime, dataUrl: 'data:' + mime + ';base64,' + r.buf.toString('base64') };
}

async function iconFor(hostRaw) {
  const host = iconHostOf(hostRaw);
  if (!host) return { url: '', retry: false };
  const s = readSettings();
  if (!s.serverUrl) return { url: '', retry: false };
  const origin = safeIconOrigin(s.serverUrl);
  if (!origin) {
    iconMem.delete(host);
    try { fs.rmSync(iconFile(host), { force: true }); } catch (_) {}
    return { url: '', retry: false };
  }
  const now = Date.now();
  const mem = iconMem.get(host) || readIconDisk(host);
  if (mem && typeof mem.at === 'number' && now - mem.at < ICON_TTL_MS) {
    iconMem.set(host, mem);
    return { url: mem.dataUrl, retry: false };
  }
  const failed = iconFail.get(host);
  if (failed && now - failed.at < ICON_FAIL_TTL_MS) {
    if (mem) return { url: mem.dataUrl, retry: false }; // 过期旧图兜底
    return { url: '', retry: !!failed.retry };
  }
  let task = iconInflight.get(host);
  if (!task) {
    task = iconSlot(() => fetchIcon(host, s))
      .then((r) => {
        if (r && r.kind === 'unsafe') {
          // 服务端地址或重定向越界：不采用抓回的字节，也不保留旧图标/磁盘缓存。
          iconMem.delete(host);
          try { fs.rmSync(iconFile(host), { force: true }); } catch (_) {}
          iconFail.set(host, { at: Date.now(), retry: false });
          return { url: '', retry: false };
        }
        if (r && r.kind === 'ok' && r.dataUrl) {
          const rec = { at: Date.now(), type: r.type, dataUrl: r.dataUrl };
          iconMem.set(host, rec);
          writeIconDisk(host, rec);
          iconFail.delete(host);
          return { url: rec.dataUrl, retry: false };
        }
        if (mem) return { url: mem.dataUrl, retry: false }; // 刷新失败时保留过期旧图
        const retry = !!(r && (r.kind === 'timeout' || r.kind === 'network'));
        iconFail.set(host, { at: Date.now(), retry });
        return { url: '', retry };
      })
      .catch(() => {
        if (mem) return { url: mem.dataUrl, retry: false };
        iconFail.set(host, { at: Date.now(), retry: true });
        return { url: '', retry: true };
      });
    const wrapped = task.finally(() => { iconInflight.delete(host); });
    iconInflight.set(host, wrapped);
    return wrapped;
  }
  return task;
}

/* ---------------- CLI 定位（不自动下载；只接受用户选定且完整性匹配的文件） ---------------- */

function exists(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; }
}

function pushLocalPath(list, seen, value, requireBwName) {
  const raw = typeof value === 'string' ? value.trim().replace(/^"+|"+$/g, '') : '';
  if (!raw || !path.isAbsolute(raw)) return;
  if (!/\.exe$/i.test(raw)) return;
  if (requireBwName && path.basename(raw).toLowerCase() !== 'bw.exe') return;
  const key = raw.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  list.push(raw);
}

// 本机自动探测只产生“候选路径”；在执行前仍逐一验 Authenticode、发行者、版本并绑定 SHA-256。
function localCliCandidates(s) {
  const out = [];
  const seen = new Set();
  pushLocalPath(out, seen, s && s.cliPath, false);
  const env = process.env || {};
  const local = path.join(HOME, 'AppData', 'Local');
  [
    path.join(HOME, '.utools-vault', 'bin', 'bw.exe'),
    path.join(local, 'Bitwarden CLI', 'bw.exe'),
    path.join(local, 'Programs', 'Bitwarden CLI', 'bw.exe'),
    path.join(env.ProgramFiles || 'C:\\Program Files', 'Bitwarden CLI', 'bw.exe'),
    path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Bitwarden CLI', 'bw.exe'),
  ].forEach((p) => pushLocalPath(out, seen, p, true));
  const pathValue = env.PATH || env.Path || '';
  String(pathValue).split(path.delimiter).forEach((dir) => {
    pushLocalPath(out, seen, path.isAbsolute(dir || '') ? path.join(dir, 'bw.exe') : '', true);
  });
  return out;
}

function detectCli() {
  const s = readSettings();
  let selected = '';
  if (/\.exe$/i.test(s.cliPath || '') && /^[a-f0-9]{64}$/i.test(s.cliHash || '') && exists(s.cliPath)) {
    try {
      const real = fs.realpathSync(s.cliPath);
      if (/\.exe$/i.test(real) && fileSha256Sync(real) === s.cliHash.toLowerCase()) selected = real;
    } catch (_) {}
  }
  const hints = [];
  const seen = new Set();
  for (const p of localCliCandidates(s)) {
    try {
      if (!exists(p)) continue;
      const real = fs.realpathSync(p);
      const key = real.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      hints.push(real);
    } catch (_) {}
  }
  return { path: selected, candidates: hints };
}

function updateAutoCli(patch) {
  const now = Date.now();
  Object.assign(autoConfigStatus.cli, patch || {}, { updatedAt: now });
  autoConfigStatus.updatedAt = now;
}

function updateAutoCa(ca) {
  const now = Date.now();
  const value = ca && ca.ok
    ? {
        status: ca.already ? 'already' : 'success',
        message: ca.already ? '已复用当前有效的托管 CA 证书' : '已自动识别并配置本机 CA 证书',
        path: ca.path || '',
        source: ca.source || '',
        fingerprintSha256: (ca.info && ca.info.fingerprintSha256) || '',
        error: '',
      }
    : {
        status: 'failure',
        message: '未自动识别到可用的本机 CA（可选项）',
        path: '',
        source: '',
        fingerprintSha256: '',
        error: (ca && ca.message) || '未检测到本机可用的 CA 证书',
      };
  Object.assign(autoConfigStatus.ca, value, { updatedAt: now });
  autoConfigStatus.updatedAt = now;
}

function snapshotAutoConfig() {
  const s = autoConfigStatus;
  return {
    phase: s.phase,
    running: s.running,
    ok: s.ok,
    message: s.message,
    startedAt: s.startedAt,
    finishedAt: s.finishedAt,
    updatedAt: s.updatedAt,
    cli: Object.assign({}, s.cli),
    ca: Object.assign({}, s.ca),
  };
}

async function autoDetectCli(runId) {
  const alive = () => runId === undefined || runId === autoConfigRun;
  const cur = detectCli();
  if (cur.path) {
    if (alive()) {
      const old = readSettings();
      updateAutoCli({
        status: 'already', stage: 'done', message: '已检测到通过哈希绑定的 bw.exe，无需重新扫描',
        candidate: cur.path, index: 0, total: 0, path: cur.path,
        version: '', signer: '', sha256: old.cliHash || '', error: '',
      });
    }
    return { ok: true, detected: false, already: true, path: cur.path };
  }
  const s = readSettings();
  let firstFailure = '';
  const tried = new Set();
  const candidates = localCliCandidates(s);
  if (alive()) updateAutoCli({
    status: 'scanning', stage: 'candidate', index: 0, total: candidates.length,
    message: '正在检查本机候选可执行文件…',
  });
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (!alive()) break;
    updateAutoCli({
      status: 'scanning', stage: 'candidate', candidate, index: i + 1, total: candidates.length,
      message: '正在检查本机候选（' + (i + 1) + '/' + candidates.length + '）：' + candidate,
    });
    let real = '';
    try {
      if (!exists(candidate)) continue;
      real = fs.realpathSync(candidate);
    } catch (_) { continue; }
    const key = real.toLowerCase();
    if (tried.has(key)) continue;
    tried.add(key);
    updateAutoCli({
      status: 'verifying', stage: 'signature', candidate: real, index: i + 1, total: candidates.length,
      message: '正在校验候选（' + (i + 1) + '/' + candidates.length + '）：' + real,
    });
    const verified = await verifyCliBinary(real, (stage, message) => {
      if (!alive()) return;
      updateAutoCli({ status: 'verifying', stage, candidate: real, message: message + '：' + real });
    });
    if (!verified.ok) {
      if (!firstFailure) firstFailure = verified.message || '';
      if (alive()) updateAutoCli({
        status: 'scanning', stage: 'candidate', candidate: real, index: i + 1, total: candidates.length,
        message: '候选未通过校验：' + (verified.message || '签名或版本无效') + '；继续检查…',
      });
      continue;
    }
    saveSettingsInternal({ cliPath: verified.path, cliHash: verified.sha256 }, { allowCli: true });
    if (alive()) updateAutoCli({
      status: 'success', stage: 'done', candidate: verified.path, path: verified.path,
      version: verified.version, signer: verified.subject, sha256: verified.sha256, error: '',
      message: '已自动识别并校验 bw ' + verified.version + '，已绑定路径与文件 SHA-256',
    });
    return {
      ok: true,
      detected: true,
      path: verified.path,
      version: verified.version,
      signer: verified.subject,
      sha256: verified.sha256,
    };
  }
  const message = firstFailure || '未检测到本机可用的 bw.exe';
  if (alive()) updateAutoCli({
    status: 'failure', stage: 'failed', index: candidates.length, total: candidates.length,
    error: message, message: '自动识别失败：' + message,
  });
  return { ok: false, detected: false, path: '', message };
}

function cliPath() {
  const p = detectCli().path;
  if (!p) throw new Error('还没有选定可用的 Bitwarden CLI（bw.exe）。请到「设置」里用原生选择框选定 bw.exe。');
  return p;
}

function cliEnv(extra) {
  const s = readSettings();
  const env = Object.assign({}, process.env);
  // 清掉从父进程意外继承的凭据，只允许本次 cli()/spawnServe() 显式传入。
  delete env.BW_PASSWORD;
  delete env.BW_SESSION;
  delete env.BW_CLIENTID;
  delete env.BW_CLIENTSECRET;
  Object.assign(env, extra || {});
  if (s.caPath && exists(s.caPath)) env.NODE_EXTRA_CA_CERTS = s.caPath;
  else delete env.NODE_EXTRA_CA_CERTS;
  return env;
}

function runFile(bin, args, options) {
  return new Promise((resolve, reject) => {
    const opts = Object.assign({ windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: MAX_BUFFER }, options || {});
    execFile(bin, args, opts, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(String(stderr || stdout || err.message || err).trim().slice(0, 400));
        e.code = err.code;
        reject(e);
        return;
      }
      resolve({ stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

const cliHashCache = new Map();
function fileSha256Sync(file) {
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error('不是文件');
  const key = path.resolve(file).toLowerCase() + '|' + st.size + '|' + st.mtimeMs;
  if (cliHashCache.has(key)) return cliHashCache.get(key);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  cliHashCache.set(key, hash);
  return hash;
}

async function verifyCliBinary(input, onStage) {
  const stage = (name, message) => {
    if (typeof onStage !== 'function') return;
    try { onStage(name, message); } catch (_) {}
  };
  let real = '';
  try {
    if (typeof input !== 'string' || !path.isAbsolute(input)) return { ok: false, message: '请选择一个绝对路径下的 bw.exe' };
    if (!/\.exe$/i.test(input)) return { ok: false, message: '只接受 .exe，拒绝 .cmd/.bat/.ps1 等转发脚本' };
    const st = fs.statSync(input);
    if (!st.isFile()) return { ok: false, message: '所选路径不是文件' };
    real = fs.realpathSync(input);
    if (!/\.exe$/i.test(real)) return { ok: false, message: '重解析后的目标不是 .exe' };
  } catch (_) {
    return { ok: false, message: '所选文件不存在或无法读取' };
  }

  // 先验 Windows Authenticode 与发行者，再执行任何代码；未验过不跑 --version。
  try {
    stage('signature', '正在核验 Authenticode 签名与发布者（Bitwarden Inc.）');
    const ps = [
      "$ErrorActionPreference='Stop'",
      '$s=Get-AuthenticodeSignature -LiteralPath $env:BW_VERIFY_BIN',
      "if($null -eq $s -or $null -eq $s.SignerCertificate){throw 'no signer'}",
      '$o=[ordered]@{ status=[string]$s.Status; subject=[string]$s.SignerCertificate.Subject }',
      '[Console]::Out.Write(($o|ConvertTo-Json -Compress))',
    ].join('; ');
    const sigOut = await runFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', ps], {
      env: powershellEnv({ BW_VERIFY_BIN: real }),
      timeout: 20000,
    });
    const sig = JSON.parse(String(sigOut.stdout || '').trim());
    if (!sig || sig.status !== 'Valid') return { ok: false, message: 'bw.exe 的 Authenticode 签名无效或不受当前系统信任' };
    const subject = String(sig.subject || '');
    if (!/CN\s*=\s*"?Bitwarden,?\s+Inc\.?"?(?:\s*,|\s*$)/i.test(subject)) {
      return { ok: false, message: 'bw.exe 的签名发行者不是 Bitwarden Inc.：' + subject.slice(0, 120) };
    }
    stage('version', '签名与发布者有效，正在运行 --version 检查版本');
    const verOut = await runFile(real, ['--version'], { timeout: 15000 });
    const version = String(verOut.stdout || '').trim();
    if (!/^\d+\.\d+\.\d+/.test(version)) return { ok: false, message: 'bw.exe --version 返回异常：' + version.slice(0, 120) };
    const sha256 = fileSha256Sync(real);
    return { ok: true, path: real, version, subject, sha256 };
  } catch (e) {
    return { ok: false, message: '无法验证 bw.exe 的签名或版本：' + (e && e.message || e) };
  }
}

/* ---------------- CLI ---------------- */
function cli(args, extraEnv) {
  return new Promise((resolve, reject) => {
    const bin = cliPath();
    if (!/\.exe$/i.test(bin)) return reject(new Error('拒绝执行非 .exe 的 CLI 路径'));
    execFile(
      bin,
      args,
      { env: cliEnv(extraEnv), maxBuffer: MAX_BUFFER, windowsHide: true, encoding: 'utf8', timeout: 120000 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(((stderr || stdout || err.message) + '').trim()));
        resolve(stdout);
      }
    );
  });
}

function masterPassword() {
  const s = readSettings();
  if (!s.rememberPassword) return runtimePwd || '';
  return secretOf('master') || runtimePwd || '';
}

function apiKey() {
  const s = readSettings();
  if (!s.rememberPassword) return runtimeApiKey || '';
  return secretOf('apiKey') || runtimeApiKey || '';
}

function armIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    lockNow().catch(() => {});
  }, IDLE_LOCK_MS);
  if (idleTimer.unref) idleTimer.unref();
}

async function lockNow() {
  stopServe();
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (outTimer) { clearTimeout(outTimer); outTimer = null; }
  clearRuntimeSecrets();
  for (const cb of lockListeners) {
    try { cb(); } catch (_) {}
  }
  return { ok: true };
}

async function unlock(force) {
  if (!force && session && Date.now() - sessionAt < 10 * 3600 * 1000) {
    armIdle();
    return session;
  }
  const s = readSettings();
  const pwd = masterPassword();
  if (!pwd) throw new Error('还没有配置主密码，请先在「设置」里填写。');

  if (s.serverUrl) {
    const rt = readRuntime();
    if (rt.lastServer !== s.serverUrl) {
      try {
        await cli(['config', 'server', s.serverUrl]);
        writeRuntime({ lastServer: s.serverUrl });
      } catch (_) {}
    }
  }
  const doUnlock = async () =>
    (await cli(['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], { BW_PASSWORD: pwd })).trim();

  try {
    session = await doUnlock();
  } catch (e) {
    if (/not logged in/i.test(e.message)) {
      const key = apiKey();
      if (s.email && key) {
        await cli(['login', '--apikey'], { BW_CLIENTID: s.clientId || '', BW_CLIENTSECRET: key });
      } else if (s.email) {
        // 密码只走环境变量，不出现在命令行参数或进程列表里。
        await cli(['login', s.email, '--passwordenv', 'BW_PASSWORD', '--raw'], { BW_PASSWORD: pwd });
      } else {
        throw new Error('未登录 Bitwarden CLI，且没有可用的登录凭据。');
      }
      session = await doUnlock();
    } else throw e;
  }
  if (!session) throw new Error('解锁返回空会话');
  sessionAt = Date.now();
  writeRuntime({ lastServer: s.serverUrl, lastUnlock: sessionAt });
  armIdle();
  return session;
}

/* ---------------- serve ---------------- */
function httpReq(port, method, urlPath, token, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = { Authorization: 'Bearer ' + token };
    if (data) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = data.length;
    }
    const req = http.request({ host: HOST, port, path: urlPath, method, headers, timeout: 20000 }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (buf += c));
      res.on('end', () => resolve({ code: res.statusCode, body: buf }));
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function waitReady(port, token, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const r = await httpReq(port, 'GET', '/status', token);
      if (r.code === 200) return true;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

function tcpBusy(port, ms) {
  return new Promise((resolve) => {
    const s = net.connect({ host: HOST, port });
    const done = (v) => { try { s.destroy(); } catch (_) {} resolve(v); };
    s.setTimeout(ms || 400);
    s.once('connect', () => done(true));
    s.once('timeout', () => done(true));
    s.once('error', () => done(false));
  });
}

function killTree(child) {
  if (!child || !child.pid) return;
  try { child.kill(); } catch (_) {}
  try { spawn(TASKKILL, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch (_) {}
}

function normExe(p) {
  try { return path.resolve(String(p || '').replace(/^\\\\\?\\/, '')).toLowerCase(); } catch (_) { return ''; }
}

function inspectOwnedProcess(pid, port) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(null);
    const ps = [
      "$ErrorActionPreference='Stop'",
      '$checkPid=[int]$env:BW_CHECK_PID',
      '$checkPort=[int]$env:BW_CHECK_PORT',
      "$p=Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $checkPid)",
      'if($null -eq $p){exit 2}',
      '$tcp=@(Get-NetTCPConnection -State Listen -LocalPort $checkPort -ErrorAction Stop | Where-Object { $_.OwningProcess -eq $checkPid })',
      '$created=[DateTimeOffset]$p.CreationDate',
      '$o=[ordered]@{ pid=[int]$p.ProcessId; exe=[string]$p.ExecutablePath; cmd=[string]$p.CommandLine; startMs=$created.ToUnixTimeMilliseconds(); listening=($tcp.Count -gt 0) }',
      '[Console]::Out.Write(($o|ConvertTo-Json -Compress))',
    ].join('; ');
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', ps], {
      env: powershellEnv({ BW_CHECK_PID: String(pid), BW_CHECK_PORT: String(port) }),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 64 * 1024,
    }, (err, stdout) => {
      if (err) return resolve(null);
      try { resolve(JSON.parse(String(stdout || '').trim())); } catch (_) { resolve(null); }
    });
  });
}

async function killStaleServe(rt) {
  try {
    if (!rt) return;
    const pid = Number(rt.pid);
    const port = Number(rt.port);
    const startedAt = Number(rt.startedAt);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
    if (PORTS.indexOf(port) < 0 || !Number.isFinite(startedAt) || !rt.exe) return;
    const selected = detectCli().path;
    if (!selected || normExe(rt.exe) !== normExe(selected)) return;
    if (!(await tcpBusy(port))) return;
    // runtime.json 只是线索：必须同时核对 PID 对应的真实可执行文件、命令行端口/主机、
    // 进程创建时间与端口占用者，全部吻合才可能清理旧 bw serve 进程树。
    const info = await inspectOwnedProcess(pid, port);
    if (!info || Number(info.pid) !== pid || !info.listening) return;
    if (!info.exe || normExe(info.exe) !== normExe(selected)) return;
    if (!Number.isFinite(Number(info.startMs)) || Math.abs(Number(info.startMs) - startedAt) > 15000) return;
    const cmd = String(info.cmd || '');
    if (!/(?:^|\s)serve(?:\s|$)/i.test(cmd)) return;
    if (!new RegExp('--port\\s+"?' + port + '(?=\\s|"|$)', 'i').test(cmd)) return;
    if (!/--host(?:name)?\s+"?127\.0\.0\.1(?=\s|"|$)/i.test(cmd)) return;
    await new Promise((resolve) => {
      try { execFile(TASKKILL, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => resolve()); }
      catch (_) { resolve(); }
    });
    for (let i = 0; i < 8 && (await tcpBusy(port)); i++) await new Promise((r) => setTimeout(r, 150));
  } catch (_) {}
}

async function spawnServe(order, token, rt) {
  await killStaleServe(rt);
  for (const port of order) {
    if (await tcpBusy(port)) continue;
    const bin = cliPath();
    const startedAt = Date.now();
    const child = spawn(bin, ['serve', '--port', String(port), '--hostname', HOST], {
      env: cliEnv({ BW_SESSION: token }),
      stdio: 'ignore',
      windowsHide: true,
      detached: true,
    });
    child.on('error', () => {});
    try { child.unref(); } catch (_) {}
    child.on('exit', () => {
      if (serve && serve.child === child) serve = null;
    });
    if (await waitReady(port, token, 15000)) {
      serve = { port, child, token };
      writeRuntime({ port, pid: child.pid, exe: bin, startedAt, lastServe: Date.now() });
      return port;
    }
    killTree(child);
  }
  return 0;
}

async function ensureServe(force) {
  if (!force && serve && serve.child && !serve.child.killed) return serve.port;

  const rt = readRuntime();
  const order = [];
  if (rt.port && PORTS.indexOf(rt.port) >= 0) order.push(rt.port);
  PORTS.forEach((x) => {
    if (order.indexOf(x) < 0) order.push(x);
  });

  // 内存里有会话时，先看有没有活着的 serve（最理想：0 次 CLI 调用）
  if (!force && session) {
    for (const port of order) {
      if (await waitReady(port, session, 500)) {
        writeRuntime({ port });
        serve = { port, child: serve ? serve.child : null, token: session };
        armIdle();
        return port;
      }
    }
    const reused = await spawnServe(order, session, rt);
    if (reused) {
      armIdle();
      return reused;
    }
    session = null;
    sessionAt = 0;
  }

  const token = await unlock(force);
  for (const port of order) {
    if (await waitReady(port, token, 400)) {
      writeRuntime({ port });
      serve = { port, child: serve ? serve.child : null, token };
      armIdle();
      return port;
    }
  }
  const port = await spawnServe(order, token, rt);
  if (port) {
    armIdle();
    return port;
  }
  throw new Error('bw serve 启动失败（端口都被占用）');
}

async function api(method, urlPath, body, retried) {
  armIdle();
  let port;
  let token;
  try {
    port = await ensureServe(false);
    token = session || (await unlock());
  } catch (e) {
    if (retried) throw e;
    stopServe();
    return api(method, urlPath, body, true);
  }
  let r;
  try {
    r = await httpReq(port, method, urlPath, token, body);
  } catch (e) {
    if (retried) throw e;
    stopServe();
    return api(method, urlPath, body, true);
  }
  if (r.code === 401 || r.code === 403) {
    if (retried) throw new Error('鉴权失败（HTTP ' + r.code + '）');
    stopServe();
    await unlock(true);
    return api(method, urlPath, body, true);
  }
  let parsed = null;
  try { parsed = r.body ? JSON.parse(r.body) : null; } catch (_) {}
  const msg = parsed && parsed.message ? String(parsed.message) : '';
  if (parsed && parsed.success === false && /lock|unauthor|invalid|re-?auth|session/i.test(msg) && !retried) {
    stopServe();
    await unlock(true);
    return api(method, urlPath, body, true);
  }
  if (r.code >= 400) throw new Error(msg || r.body || 'HTTP ' + r.code);
  if (parsed && parsed.success === false) throw new Error(msg || '请求失败');
  return parsed || {};
}

// 条目写入前清理未知原型键，递归只保留 JSON 数据，避免 __proto__ 一类键污染对象。
function cleanJsonValue(v, depth) {
  if (depth > 32) return undefined;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (Array.isArray(v)) {
    return v.map((x) => {
      const c = cleanJsonValue(x, depth + 1);
      return c === undefined ? null : c;
    });
  }
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const c = cleanJsonValue(v[k], depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}

function unwrap(o) {
  let cur = o;
  for (let i = 0; i < 4; i++) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur) || !('data' in cur)) break;
    if ('success' in cur || 'object' in cur || Array.isArray(cur.data)) cur = cur.data;
    else break;
  }
  return cur;
}

/* ---------------- CA 证书（只读取、展示、导入用户明确选中的本地文件） ---------------- */

function loadCertificateFile(file) {
  if (!file || !exists(file)) throw new Error('证书文件不存在');
  const st = fs.statSync(file);
  if (!st.isFile() || st.size <= 0 || st.size > CA_MAX_BYTES) throw new Error('证书文件为空或超过 128 KB');
  const buf = fs.readFileSync(file);
  const x509 = new crypto.X509Certificate(buf);
  if (x509.ca === false) throw new Error('所选文件不是 CA 证书（Basic Constraints 未标记 CA）');
  const from = Date.parse(x509.validFrom);
  const to = Date.parse(x509.validTo);
  const now = Date.now();
  if (Number.isFinite(from) && from > now) throw new Error('所选 CA 证书尚未生效');
  if (Number.isFinite(to) && to < now) throw new Error('所选 CA 证书已过期');
  const raw = Buffer.from(x509.raw);
  const fp = crypto.createHash('sha256').update(raw).digest('hex').toUpperCase();
  const fingerprintSha256 = fp.match(/.{2}/g).join(':');
  const info = {
    fingerprintSha256,
    subject: x509.subject,
    issuer: x509.issuer,
    validFrom: x509.validFrom,
    validTo: x509.validTo,
    serialNumber: x509.serialNumber,
    sourceName: path.basename(file),
  };
  return { raw, x509, info };
}

function certificateInfoAt(file) {
  try { return loadCertificateFile(file).info; } catch (_) { return null; }
}

// 自动识别本机已有 CA：只读取插件自有目录、当前绑定或 NODE_EXTRA_CA_CERTS 指向的单个 CA 文件。
// 自动识别只复制到插件托管的 trusted-ca.pem 并写入插件配置，不改 Windows 根证书库；
// 手动「确认导入当前用户根证书」仍保留为显式操作。
function autoDetectCa() {
  const s = readSettings();
  if (s.caPath === MANAGED_CA_FILE && exists(MANAGED_CA_FILE)) {
    const info = certificateInfoAt(MANAGED_CA_FILE);
    if (info) return { ok: true, detected: false, already: true, path: MANAGED_CA_FILE, info };
  }
  const candidates = [];
  const seen = new Set();
  const add = (p) => {
    const raw = typeof p === 'string' ? p.trim().replace(/^"+|"+$/g, '') : '';
    if (!raw || !path.isAbsolute(raw)) return;
    const key = path.resolve(raw).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(raw);
  };
  add(MANAGED_CA_FILE);
  add(process.env && process.env.NODE_EXTRA_CA_CERTS);
  const dir = path.join(DATA_DIR, 'ca');
  try {
    fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && /\.(pem|crt|cer)$/i.test(d.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 32)
      .forEach((d) => add(path.join(dir, d.name)));
  } catch (_) {}
  let lastError = '';
  for (const candidate of candidates) {
    let rec = null;
    try { rec = loadCertificateFile(candidate); } catch (e) {
      lastError = (e && e.message) || String(e);
      continue;
    }
    const tmp = path.join(DATA_DIR, '.trusted-ca-auto-' + process.pid + '-' + crypto.randomBytes(6).toString('hex') + '.tmp');
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      if (path.resolve(candidate).toLowerCase() !== path.resolve(MANAGED_CA_FILE).toLowerCase()) {
        fs.writeFileSync(tmp, rec.x509.toString(), { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, MANAGED_CA_FILE);
        try { fs.chmodSync(MANAGED_CA_FILE, 0o600); } catch (_) {}
      }
      saveSettingsInternal({ caPath: MANAGED_CA_FILE }, { allowCa: true });
      iconMem.clear();
      iconFail.clear();
      return { ok: true, detected: true, path: MANAGED_CA_FILE, source: candidate, info: rec.info };
    } catch (e) {
      lastError = (e && e.message) || String(e);
      try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    }
  }
  return { ok: false, detected: false, path: '', message: lastError || '未检测到本机可用的 CA 证书' };
}

async function autoConfigureInternal(runId) {
  const alive = () => runId === undefined || runId === autoConfigRun;
  let ca;
  try { ca = autoDetectCa(); } catch (e) {
    ca = { ok: false, detected: false, path: '', message: (e && e.message) || String(e) };
  }
  if (alive()) {
    updateAutoCa(ca);
    autoConfigStatus.phase = 'checking_cli';
    autoConfigStatus.message = 'CA 检查结束，正在识别本机 Bitwarden CLI…';
    autoConfigStatus.updatedAt = Date.now();
  }
  let cli;
  try { cli = await autoDetectCli(runId); } catch (e) {
    cli = { ok: false, detected: false, path: '', message: (e && e.message) || String(e) };
  }
  if (alive()) {
    if (!cli.ok) {
      const message = cli.message || '未检测到本机可用的 bw.exe';
      updateAutoCli({
        status: 'failure', stage: 'failed', error: message,
        message: '自动识别失败：' + message,
      });
    }
    autoConfigStatus.running = false;
    autoConfigStatus.ok = !!cli.ok;
    autoConfigStatus.phase = cli.ok ? 'ready' : 'failed';
    autoConfigStatus.finishedAt = Date.now();
    autoConfigStatus.updatedAt = autoConfigStatus.finishedAt;
    autoConfigStatus.message = cli.ok
      ? '自动识别成功：已找到并校验可用的 Bitwarden CLI'
      : '自动识别失败：未能找到通过签名与版本校验的 Bitwarden CLI';
  }
  return { ok: !!(ca.ok || cli.ok), ca, cli };
}

function autoConfigure(force) {
  // 已结束的识别可 force 重跑；识别中无论是否 force 都复用当前任务，避免旧循环覆盖新状态。
  if (autoConfigPromise && (!force || autoConfigStatus.running)) return autoConfigPromise;
  const runId = ++autoConfigRun;
  const now = Date.now();
  autoConfigStatus = {
    phase: 'starting',
    running: true,
    ok: null,
    message: '正在开始自动识别本机 CLI 与 CA…',
    startedAt: now,
    finishedAt: 0,
    updatedAt: now,
    cli: { status: 'pending', stage: '', message: '等待检查本机 Bitwarden CLI…', candidate: '', index: 0, total: 0, path: '', version: '', signer: '', sha256: '', error: '', updatedAt: now },
    ca: { status: 'pending', message: '等待检查本机 CA 证书…', path: '', source: '', fingerprintSha256: '', error: '', updatedAt: now },
  };
  autoConfigPromise = autoConfigureInternal(runId).catch((e) => {
    const message = (e && e.message) || String(e);
    const fail = { ok: false, detected: false, path: '', message };
    if (runId === autoConfigRun) {
      updateAutoCli({ status: 'failure', stage: 'failed', error: message, message: '自动识别失败：' + message });
      autoConfigStatus.running = false;
      autoConfigStatus.ok = false;
      autoConfigStatus.phase = 'failed';
      autoConfigStatus.finishedAt = Date.now();
      autoConfigStatus.updatedAt = autoConfigStatus.finishedAt;
      autoConfigStatus.message = '自动识别失败：' + message;
    }
    return { ok: false, ca: fail, cli: fail };
  });
  return autoConfigPromise;
}

/* ---------------- 对外 API ---------------- */
const apiSurface = {
  settings() {
    const s = readSettings();
    const d = detectCli();
    const secret = s.secret || {};
    const encrypted = canEncrypt();
    const storedMaster = isEncryptedBlob(secret.master);
    const storedApi = isEncryptedBlob(secret.apiKey);
    const remember = !!s.rememberPassword && encrypted;
    return {
      serverUrl: s.serverUrl,
      email: s.email,
      clientId: s.clientId,
      rememberPassword: remember,
      encryptionAvailable: encrypted,
      theme: s.theme || 'system',
      hasPassword: storedMaster || !!runtimePwd,
      hasApiKey: storedApi || !!runtimeApiKey,
      masterPersisted: storedMaster,
      apiKeyPersisted: storedApi,
      secretsEncrypted: encrypted && (!secret.master || isEncryptedBlob(secret.master)) && (!secret.apiKey || isEncryptedBlob(secret.apiKey)),
      secretMode: storedMaster ? secret.master.enc : storedApi ? secret.apiKey.enc : 'none',
      cliPath: s.cliPath,
      resolvedCli: d.path,
      cliExists: !!d.path,
      caPath: s.caPath,
      caExists: !!s.caPath && exists(s.caPath),
      caInfo: s.caPath && exists(s.caPath) ? certificateInfoAt(s.caPath) : null,
      dataDir: DATA_DIR,
      downloadPage: DOWNLOAD_PAGE,
      credentialSessionOnly: lastCredentialFallback,
      configured: !!(s.serverUrl && s.email && (runtimePwd || (remember && storedMaster))),
    };
  },

  saveSettings(patch) {
    saveSettingsInternal(patch || {}, {});
    iconFail.clear();
    return apiSurface.settings();
  },

  // 启动时自动发现并绑定本机已有 CLI 与本机 CA；结果幂等，手动选择仍可用于替换/兜底。
  autoConfigure(force) {
    return autoConfigure(!!force);
  },

  // 供界面轮询识别阶段：只读内存快照，不暴露凭据，也不发起 I/O。
  autoConfigureStatus() {
    return snapshotAutoConfig();
  },

  // 列表里的网站图标：返回 { url: dataURL, retry }；取不到 url 为空字符串
  async iconFor(host) {
    try {
      const r = await iconFor(host);
      return { url: (r && r.url) || '', retry: !!(r && r.retry) };
    } catch (_) {
      return { url: '', retry: false };
    }
  },

  detectCli() {
    const d = detectCli();
    return { path: d.path, candidates: d.candidates };
  },

  // 只能由 preload 打开原生文件对话框；验签 + --version 全通过后才写入 cliPath。
  async chooseCli() {
    try {
      const picked = window.utools.showOpenDialog({
        title: '选择 Bitwarden CLI 可执行文件（bw.exe）',
        properties: ['openFile'],
        filters: [{ name: 'Windows 可执行文件（bw.exe）', extensions: ['exe'] }],
      });
      const p = Array.isArray(picked) ? picked[0] : '';
      if (!p) return { ok: false, canceled: true };
      const verified = await verifyCliBinary(p);
      if (!verified.ok) return verified;
      saveSettingsInternal({ cliPath: verified.path, cliHash: verified.sha256 }, { allowCli: true });
      return { ok: true, path: verified.path, version: verified.version, signer: verified.subject, sha256: verified.sha256 };
    } catch (e) {
      return { ok: false, message: e.message || String(e) };
    }
  },

  openDownload() {
    try {
      window.utools.shellOpenExternal(DOWNLOAD_PAGE);
      return { ok: true };
    } catch (e) {
      return { ok: false, message: e.message || String(e) };
    }
  },

  // 第一步：原生选择框选本地证书，只解析并暂存待确认项，不写任何配置、不导入证书库。
  chooseCa() {
    return new Promise((resolve) => {
      try {
        const picked = window.utools.showOpenDialog({
          title: '选择要核对的 CA 证书（.pem / .crt / .cer）',
          properties: ['openFile'],
          filters: [{ name: 'CA 证书', extensions: ['pem', 'crt', 'cer'] }],
        });
        const p = Array.isArray(picked) ? picked[0] : '';
        if (!p) {
          pendingCa = null;
          return resolve({ ok: false, canceled: true });
        }
        if (!exists(p)) return resolve({ ok: false, message: '这个路径下没有证书文件' });
        const rec = loadCertificateFile(p);
        pendingCa = {
          id: crypto.randomBytes(12).toString('hex'),
          raw: Buffer.from(rec.raw),
          x509: rec.x509,
          info: rec.info,
          selectedAt: Date.now(),
        };
        resolve(Object.assign({ ok: true, pending: true }, rec.info));
      } catch (e) {
        pendingCa = null;
        resolve({ ok: false, message: e.message || String(e) });
      }
    });
  },

  // 第二步：只接受刚刚在对话框里选中且尚未过期的待确认项，调用方不能传路径或覆盖字段。
  async trustCa() {
    const rec = pendingCa;
    pendingCa = null;
    if (!rec || !rec.raw || !rec.x509) return { ok: false, message: '请先通过「选择证书文件…」选定本地 CA 证书' };
    if (Date.now() - rec.selectedAt > CA_PENDING_TTL_MS) return { ok: false, message: '证书待确认已超过 5 分钟，请重新选择证书文件' };
    const tag = process.pid + '-' + crypto.randomBytes(6).toString('hex');
    const tmpDer = path.join(DATA_DIR, '.ca-import-' + tag + '.cer');
    const tmpPem = path.join(DATA_DIR, '.trusted-ca-' + tag + '.tmp');
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(tmpDer, rec.raw, { mode: 0o600 });
      fs.writeFileSync(tmpPem, rec.x509.toString(), { encoding: 'utf8', mode: 0o600 });
      // 使用绝对路径的系统 certutil，只导入 DER 临时副本到当前用户 Root；不接收任意脚本/参数。
      await runFile(CERTUTIL, ['-user', '-addstore', '-f', 'Root', tmpDer], { timeout: 20000 });
      fs.renameSync(tmpPem, MANAGED_CA_FILE);
      try { fs.chmodSync(MANAGED_CA_FILE, 0o600); } catch (_) {}
      saveSettingsInternal({ caPath: MANAGED_CA_FILE }, { allowCa: true });
      iconMem.clear();
      iconFail.clear();
      return {
        ok: true,
        message: '已导入当前 Windows 用户（CurrentUser\\Root）的受信任根证书颁发机构。',
        scope: 'CurrentUser\\Root',
        cert: rec.info,
      };
    } catch (e) {
      try { fs.rmSync(tmpPem, { force: true }); } catch (_) {}
      return { ok: false, message: '证书导入失败：' + (e && e.message || String(e)) };
    } finally {
      try { fs.rmSync(tmpDer, { force: true }); } catch (_) {}
    }
  },

  lockNow() {
    return lockNow();
  },

  // 主进程自动锁定（空闲 / 退后台 / 手动）时通知界面立即清空已渲染的条目。
  onLock(callback) {
    if (typeof callback !== 'function') return () => {};
    lockListeners.add(callback);
    return () => { lockListeners.delete(callback); };
  },

  async test(override) {
    const t0 = Date.now();
    try {
      if (override && typeof override === 'object') saveSettings(override);
      stopServe();
      const token = await unlock(true);
      const port = await ensureServe(false);
      const st = unwrap(JSON.parse((await httpReq(port, 'GET', '/status', token)).body));
      return { ok: true, ms: Date.now() - t0, status: st };
    } catch (e) {
      return { ok: false, ms: Date.now() - t0, message: e.message || String(e) };
    }
  },

  async status() {
    await unlock();
    try {
      const port = await ensureServe(false);
      return unwrap(JSON.parse((await httpReq(port, 'GET', '/status', session)).body));
    } catch (e) {
      return JSON.parse((await cli(['status', '--raw'])) || '{}');
    }
  },

  async listAll() {
    const t0 = Date.now();
    const items = unwrap(await api('GET', '/list/object/items')) || [];
    const folders = unwrap(await api('GET', '/list/object/folders')) || [];
    return { items, folders, ms: Date.now() - t0 };
  },

  // 回收站只从服务端实时读取，不能混入正常条目列表
  async listTrash() {
    const t0 = Date.now();
    const ret = unwrap(await api('GET', '/list/object/items?trash=true'));
    if (!Array.isArray(ret)) throw new Error('回收站列表格式异常');
    return { items: ret, ms: Date.now() - t0 };
  },

  async restoreItem(id) {
    if (!id) throw new Error('缺少要恢复的条目 ID');
    // bw serve 的恢复路由是 POST /restore/:object/:id（不是 PUT）；成功时只返回 { success: true }
    await api('POST', '/restore/item/' + encodeURIComponent(id));
    return { ok: true };
  },

  async getItem(id) {
    return unwrap(await api('GET', '/object/item/' + encodeURIComponent(id)));
  },

  async saveItem(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string' || !item.id) {
      throw new Error('条目数据格式异常');
    }
    const body = cleanJsonValue(item, 0);
    if (!body) throw new Error('条目数据格式异常');
    const ret = unwrap(await api('PUT', '/object/item/' + encodeURIComponent(item.id), body));
    return { ok: true, item: ret };
  },

  async createItem(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('条目数据格式异常');
    const body = cleanJsonValue(obj, 0);
    const ret = unwrap(await api('POST', '/object/item', body));
    return { ok: true, item: ret, id: ret && ret.id };
  },

  async removeItem(id) {
    unwrap(await api('DELETE', '/object/item/' + encodeURIComponent(id)));
    return { ok: true };
  },

  /* ---- 分组（folder）增删改 ---- */
  async createFolder(name) {
    const ret = unwrap(await api('POST', '/object/folder', { name: String(name) }));
    return { ok: true, folder: ret, id: ret && ret.id };
  },

  async renameFolder(id, name) {
    const ret = unwrap(await api('PUT', '/object/folder/' + encodeURIComponent(id), { name: String(name) }));
    return { ok: true, folder: ret };
  },

  async removeFolder(id) {
    unwrap(await api('DELETE', '/object/folder/' + encodeURIComponent(id)));
    return { ok: true };
  },

  async sync() {
    unwrap(await api('POST', '/sync'));
    return { ok: true };
  },

  dispose() {
    stopServe();
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    if (outTimer) { clearTimeout(outTimer); outTimer = null; }
    clearRuntimeSecrets();
  },
};

window.vault = apiSurface;

// 退到后台先留着 serve（下次打开秒开），60 秒没人用就 lock + 回收
try {
  if (window.utools && window.utools.onPluginOut) {
    window.utools.onPluginOut(() => {
      if (outTimer) clearTimeout(outTimer);
      outTimer = setTimeout(() => { outTimer = null; lockNow().catch(() => {}); }, OUT_GRACE_MS);
      if (outTimer.unref) outTimer.unref();
    });
  }
  if (window.utools && window.utools.onExit) {
    window.utools.onExit(() => apiSurface.dispose());
  }
} catch (_) {}

// 启动后按配置预热一次（只有配置齐全时才解锁，避免首次打开空转）
