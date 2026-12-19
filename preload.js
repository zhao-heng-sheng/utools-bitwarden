// preload.js — 密码库数据层（CommonJS，运行在 uTools 的 Node 上下文）
//
// 数据通道：先 `bw unlock` 拿会话，再在 127.0.0.1 起一个 `bw serve`，
// 走它自己的 HTTP 接口读写全量字段（比反复起 CLI 快两个数量级）。
//
// 安全边界（按 uTools 插件自查规范）：
//   * 不下载、不执行任何外部二进制；bw.exe 由用户自行从官方渠道安装并选定位置；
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
const CACHE_FILE = path.join(DATA_DIR, 'cache.json');
const RUNTIME_FILE = path.join(DATA_DIR, 'runtime.json');

const HOST = '127.0.0.1';
const PORTS = [18089, 18090, 18091, 18092];
const MAX_BUFFER = 256 * 1024 * 1024;
const IDLE_LOCK_MS = 5 * 60 * 1000;
const OUT_GRACE_MS = 60 * 1000;

const DOWNLOAD_PAGE = 'https://github.com/bitwarden/cli/releases/latest';

let session = null;
let sessionAt = 0;
let serve = null; // { port, child, token }
let runtimePwd = ''; // 未勾「记住主密码」时的会话内密码
let idleTimer = null;
let outTimer = null;

/* ---------------- 系统加密（safeStorage → DPAPI → 明文兜底） ---------------- */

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

function dpapi(text, protect) {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', protect ? PS_PROTECT : PS_UNPROTECT], {
      input: text,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
    });
    return (out || '').trim();
  } catch (_) {
    return '';
  }
}

// 返回 { enc, data }，enc ∈ safe-storage | dpapi | plain
function seal(text) {
  if (!text) return { enc: 'plain', data: '' };
  if (safeStorage) {
    try {
      return { enc: 'safe-storage', data: safeStorage.encryptString(String(text)).toString('base64') };
    } catch (_) {}
  }
  const hex = dpapi(String(text), true);
  if (hex) return { enc: 'dpapi', data: hex };
  return { enc: 'plain', data: String(text) };
}

function unseal(blob) {
  if (!blob || !blob.data) return '';
  try {
    if (blob.enc === 'safe-storage' && safeStorage) {
      return safeStorage.decryptString(Buffer.from(blob.data, 'base64'));
    }
    if (blob.enc === 'dpapi') return dpapi(String(blob.data), false);
  } catch (_) {}
  return blob.enc === 'plain' ? String(blob.data) : '';
}

/* ---------------- 配置 ---------------- */

const DEFAULTS = {
  serverUrl: '',
  email: '',
  clientId: '',
  cliPath: '',
  caPath: '',
  rememberPassword: true,
  theme: 'system',
};

function writeCache(items, folders) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify({ savedAt: Date.now(), items, folders }), 'utf8');
  } catch (_) {}
}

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

function readCache() {
  try {
    const obj = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8').replace(/^\uFEFF/, ''));
    if (!obj || !Array.isArray(obj.items)) return null;
    return { items: obj.items, folders: Array.isArray(obj.folders) ? obj.folders : [], savedAt: obj.savedAt || 0 };
  } catch (_) {
    return null;
  }
}

function readSettings() {
  let obj = {};
  try {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') obj = parsed;
  } catch (_) {}
  const cur = Object.assign({}, DEFAULTS, obj);
  const old = Object.assign({}, obj);
  cur.secret = obj.secret && typeof obj.secret === 'object' ? obj.secret : undefined;

  // 兼容旧版本明文配置：迁移一次，随后抹掉明文
  let dirty = false;
  if (!old.secret && (old.masterPassword || old.clientSecret)) {
    cur.secret = {
      master: seal(old.masterPassword || ''),
      apiKey: seal(old.clientSecret || ''),
    };
    dirty = true;
  }
  delete cur.masterPassword;
  delete cur.clientSecret;
  if (dirty) {
    try { writeSettingsFile(cur); } catch (_) {}
  }
  if (cur.secret === undefined) delete cur.secret;
  return cur;
}

function writeSettingsFile(next) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const body = JSON.stringify(next, null, 2);
  fs.writeFileSync(SETTINGS_FILE, body, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(SETTINGS_FILE, 0o600); } catch (_) {}
  return next;
}

function secretOf(key) {
  const s = readSettings();
  const blob = s.secret && s.secret[key];
  return blob ? unseal(blob) : '';
}

function stopServe() {
  if (serve && serve.child) killTree(serve.child);
  serve = null;
  session = null;
  sessionAt = 0;
}

function saveSettings(patch) {
  const cur = readSettings();
  const p = patch || {};
  const next = Object.assign({}, cur, p);
  delete next.secret;
  delete next.masterPassword;
  delete next.clientSecret;
  const secret = Object.assign({}, cur.secret || {});

  if (typeof p.masterPassword === 'string' && p.masterPassword !== '') {
    secret.master = seal(p.masterPassword);
    if (!p.rememberPassword && p.rememberPassword !== undefined) runtimePwd = p.masterPassword;
  }
  if (typeof p.clientSecret === 'string') {
    secret.apiKey = p.clientSecret ? seal(p.clientSecret) : { enc: 'plain', data: '' };
  }
  if (next.rememberPassword === false) {
    secret.master = { enc: 'plain', data: '' };
    secret.apiKey = { enc: 'plain', data: '' };
  }
  next.secret = secret;

  writeSettingsFile(next);
  if (typeof p.masterPassword === 'string' && p.masterPassword !== '') runtimePwd = p.masterPassword;
  stopServe();
  return next;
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
    const o = JSON.parse(fs.readFileSync(iconFile(host), 'utf8'));
    if (!o || o.host !== host) return null;
    if (typeof o.dataUrl !== 'string' || !/^data:image\//i.test(o.dataUrl)) return null;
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

function fetchIconReq(u, ca, redirects, deadline) {
  return new Promise((resolve) => {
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
          if (!next || (next.protocol !== 'https:' && next.protocol !== 'http:')) return finish({ kind: 'bad' });
          settled = true;
          clearTimeout(timer);
          fetchIconReq(next, ca, redirects + 1, deadline).then(resolve);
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
  if (base.protocol !== 'https:' && base.protocol !== 'http:') return { kind: 'bad' };
  let u = null;
  try { u = new URL('/icons/' + encodeURIComponent(host) + '/icon.png', base.origin); } catch (_) { return { kind: 'bad' }; }
  let ca;
  if (base.protocol === 'https:') {
    try { ca = tls.rootCertificates.slice(); } catch (_) { ca = undefined; }
    if (ca && s.caPath && exists(s.caPath)) {
      try { ca = ca.concat([fs.readFileSync(s.caPath, 'utf8')]); } catch (_) {}
    }
  }
  const deadline = Date.now() + ICON_TIMEOUT_MS;
  const r = await fetchIconReq(u, ca, 0, deadline);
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

/* ---------------- CLI 定位（不自动下载，只探测/由用户指定） ---------------- */

function exists(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; }
}

function detectCli() {
  const s = readSettings();
  const cands = [];
  if (s.cliPath) cands.push(s.cliPath);
  if (process.env.BW_CLI_PATH) cands.push(process.env.BW_CLI_PATH);
  try {
    const where = execFileSync('where', ['bw'], { encoding: 'utf8', windowsHide: true });
    where.split(/\r?\n/).filter(Boolean).forEach((p) => cands.push(p.trim()));
  } catch (_) {}
  const env = process.env;
  [
    path.join(env.LOCALAPPDATA || '', 'Bitwarden CLI', 'bw.exe'),
    path.join(env.LOCALAPPDATA || '', 'Programs', 'Bitwarden CLI', 'bw.exe'),
    path.join(env.ProgramFiles || '', 'Bitwarden CLI', 'bw.exe'),
    path.join(HOME, 'AppData', 'Local', 'Bitwarden CLI', 'bw.exe'),
    path.join(HOME, '.utools-vault', 'bin', 'bw.exe'),
  ].forEach((p) => cands.push(p));
  // 优先真正的 .exe：.cmd/.bat 只是转发脚本，execFile 不能直接跑
  const alive = cands.filter((p) => exists(p));
  const rank = (p) => (/\.exe$/i.test(p) ? 2 : 1);
  alive.sort((a, b) => rank(b) - rank(a));
  return { path: alive[0] || '', candidates: cands.filter(Boolean) };
}

function cliPath() {
  const p = detectCli().path;
  if (!p) throw new Error('找不到 Bitwarden CLI（bw.exe）。请先按官方文档安装，再到「设置」里选它。');
  return p;
}

function cliEnv(extra) {
  const s = readSettings();
  const env = Object.assign({}, process.env, extra || {});
  if (s.caPath && exists(s.caPath)) env.NODE_EXTRA_CA_CERTS = s.caPath;
  else delete env.NODE_EXTRA_CA_CERTS;
  return env;
}

/* ---------------- CLI ---------------- */
function cli(args, extraEnv) {
  return new Promise((resolve, reject) => {
    const bin = cliPath();
    const needsShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
    execFile(
      bin,
      args,
      { env: cliEnv(extraEnv), maxBuffer: MAX_BUFFER, windowsHide: true, encoding: 'utf8', shell: needsShell },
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

function armIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    lockNow().catch(() => {});
  }, IDLE_LOCK_MS);
  if (idleTimer.unref) idleTimer.unref();
}

async function lockNow() {
  const had = !!session || !!serve;
  stopServe();
  if (had) {
    try { await cli(['lock']); } catch (_) {}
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
      const apiKey = secretOf('apiKey');
      if (s.email && apiKey) {
        await cli(['login', '--apikey'], { BW_CLIENTID: s.clientId || '', BW_CLIENTSECRET: apiKey });
      } else if (s.email) {
        await cli(['login', s.email, pwd, '--raw']);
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
  try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch (_) {}
}

async function killStaleServe(rt) {
  try {
    if (!rt || !rt.pid) return;
    if (!(await tcpBusy(rt.port || 0))) return;
    spawn('taskkill', ['/PID', String(rt.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    await new Promise((r) => setTimeout(r, 300));
  } catch (_) {}
}

async function spawnServe(order, token, rt) {
  await killStaleServe(rt);
  for (const port of order) {
    if (await tcpBusy(port)) continue;
    const child = spawn(cliPath(), ['serve', '--port', String(port), '--hostname', HOST], {
      env: cliEnv({ BW_SESSION: token }),
      stdio: 'ignore',
      windowsHide: true,
      detached: true,
    });
    try { child.unref(); } catch (_) {}
    child.on('exit', () => {
      if (serve && serve.child === child) serve = null;
    });
    if (await waitReady(port, token, 15000)) {
      serve = { port, child, token };
      writeRuntime({ port, pid: child.pid, lastServe: Date.now() });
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

function unwrap(o) {
  let cur = o;
  for (let i = 0; i < 4; i++) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur) || !('data' in cur)) break;
    if ('success' in cur || 'object' in cur || Array.isArray(cur.data)) cur = cur.data;
    else break;
  }
  return cur;
}

/* ---------------- 对外 API ---------------- */
const apiSurface = {
  settings() {
    const s = readSettings();
    const d = detectCli();
    const secret = s.secret || {};
    return {
      serverUrl: s.serverUrl,
      email: s.email,
      clientId: s.clientId,
      rememberPassword: !!s.rememberPassword,
      theme: s.theme || 'system',
      hasPassword: !!(secret.master && secret.master.data),
      hasApiKey: !!(secret.apiKey && secret.apiKey.data),
      secretsEncrypted: [secret.master, secret.apiKey].every((b) => !b || !b.data || b.enc !== 'plain'),
      secretMode: (secret.master && secret.master.enc) || 'none',
      cliPath: s.cliPath,
      resolvedCli: d.path,
      cliExists: !!d.path,
      caPath: s.caPath,
      caExists: !!s.caPath && exists(s.caPath),
      dataDir: DATA_DIR,
      downloadPage: DOWNLOAD_PAGE,
      configured: !!(s.serverUrl && s.email && (secret.master && secret.master.data || runtimePwd)),
    };
  },

  saveSettings(patch) {
    saveSettings(patch || {});
    iconFail.clear();
    return apiSurface.settings();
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

  // 让用户自己选 bw 可执行文件；选完跑一次 --version 确认能执行
  chooseCli() {
    return new Promise((resolve) => {
      try {
        const picked = window.utools.showOpenDialog({
          title: '选择 Bitwarden CLI 可执行文件（bw.exe）',
          properties: ['openFile'],
          filters: [{ name: '可执行文件', extensions: ['exe'] }],
        });
        const p = Array.isArray(picked) ? picked[0] : '';
        if (!p) return resolve({ ok: false, canceled: true });
        if (!exists(p)) return resolve({ ok: false, message: '这个路径下没有可执行文件' });
        execFile(p, ['--version'], { windowsHide: true, encoding: 'utf8', timeout: 15000 }, (err, so, se) => {
          const ver = (so || '').trim();
          if (err || !/^\d+\.\d+\.\d+/.test(ver)) {
            return resolve({ ok: false, message: '这个文件跑不起来：' + ((se || so || (err && err.message) || '') + '').trim().slice(0, 160) });
          }
          saveSettings({ cliPath: p });
          resolve({ ok: true, path: p, version: ver });
        });
      } catch (e) {
        resolve({ ok: false, message: e.message || String(e) });
      }
    });
  },

  openDownload() {
    try {
      window.utools.shellOpenExternal(DOWNLOAD_PAGE);
      return { ok: true };
    } catch (e) {
      return { ok: false, message: e.message || String(e) };
    }
  },

  trustCa() {
    return new Promise((resolve) => {
      const s = readSettings();
      if (!s.caPath || !exists(s.caPath)) return resolve({ ok: false, message: '请先选择 CA 证书文件' });
      execFile('certutil', ['-user', '-addstore', '-f', 'Root', s.caPath], { windowsHide: true }, (err, so, se) => {
        if (err) return resolve({ ok: false, message: (se || so || err.message || '').trim() });
        resolve({ ok: true, message: '已加入当前用户根证书' });
      });
    });
  },

  lockNow() {
    return lockNow();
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
    writeCache(items, folders);
    return { items, folders, ms: Date.now() - t0 };
  },

  // 回收站只从服务端实时读取，不能混入或覆盖本地 active 缓存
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

  cached() {
    return readCache();
  },

  async getItem(id) {
    return unwrap(await api('GET', '/object/item/' + encodeURIComponent(id)));
  },

  async saveItem(item) {
    const body = Object.assign({}, item);
    const ret = unwrap(await api('PUT', '/object/item/' + encodeURIComponent(item.id), body));
    return { ok: true, item: ret };
  },

  async createItem(obj) {
    const ret = unwrap(await api('POST', '/object/item', obj));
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
