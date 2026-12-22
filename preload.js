// preload.js — 密码库数据层（CommonJS，运行在 uTools 的 Node 上下文）
//
// 数据通道：先 `bw unlock` 拿会话，再在 127.0.0.1 起一个 `bw serve`，
// 走它自己的 HTTP 接口读写全量字段（比反复起 CLI 快两个数量级）。
//
// 安全边界（按 uTools 插件自查规范）：
//   * 不下载任何外部二进制；用户自行安装 bw，启动时先按平台核验再绑定和执行；
//   * 主密码 / API Key 不落明文：优先 Electron safeStorage（系统钥匙串），
//     Windows 无 safeStorage 时退化为当前用户 DPAPI；macOS 使用钥匙串，Linux 仅接受真实密钥环；文件保持 0600；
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
const PLATFORM = process.platform;
const IS_WIN = PLATFORM === 'win32';
const IS_MAC = PLATFORM === 'darwin';
const IS_LINUX = PLATFORM === 'linux';
const SUPPORTED_PLATFORM = IS_WIN || IS_MAC || IS_LINUX;
const CLI_NAME = IS_WIN ? 'bw.exe' : 'bw';
const CLI_LABEL = IS_WIN ? 'bw.exe' : 'bw';
const CLI_VERIFY_SUMMARY = IS_WIN ? '签名、发布者与版本' : IS_MAC ? 'Developer ID 签名、发布者与版本' : '原生 ELF 格式、版本与文件完整性';
const PLATFORM_LABEL = IS_WIN ? 'Windows' : IS_MAC ? 'macOS' : IS_LINUX ? 'Linux' : '当前系统';
const CLI_PUBLISHER_LABEL = IS_WIN ? 'Authenticode 签名与 Bitwarden 发布者' : IS_MAC ? 'Developer ID 签名与 Bitwarden 发布者' : '原生 ELF 格式、版本与文件哈希绑定（无发行者签名校验）';
const CA_TRUST_LABEL = IS_WIN ? '当前用户根证书存储（CurrentUser\\Root）' : '插件托管 PEM（仅对插件自身生效）';
const CREDENTIAL_PROTECTION_LABEL = IS_WIN
  ? 'Windows 用户 DPAPI（Electron 的 safeStorage 可用时优先使用）'
  : IS_MAC ? 'macOS 钥匙串（Electron safeStorage）' : 'Linux 桌面密钥环（Electron safeStorage，拒绝 basic_text）';

const HOME = os.homedir();
const DATA_DIR = path.join(HOME, '.utools-vault');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const LEGACY_CACHE_FILE = path.join(DATA_DIR, 'cache.json');
const RUNTIME_FILE = path.join(DATA_DIR, 'runtime.json');
const SECURE_CACHE_FILE = path.join(DATA_DIR, 'vault-cache.enc.json');
const SECURE_CACHE_KEY_FILE = path.join(DATA_DIR, 'vault-cache.key.json');
const SECURE_CACHE_VERSION = 1;
const SECURE_CACHE_MAX_BYTES = 128 * 1024 * 1024;
const MANAGED_CA_FILE = path.join(DATA_DIR, 'trusted-ca.pem');
const SYSTEM_ROOT = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
const POWERSHELL = path.join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const CERTUTIL = path.join(SYSTEM_ROOT, 'System32', 'certutil.exe');
const TASKKILL = path.join(SYSTEM_ROOT, 'System32', 'taskkill.exe');
const CODESIGN = '/usr/bin/codesign';
// 官方 Bitwarden macOS CLI 的 Apple Developer Team；代码签名要求将同时限定发行者与 Team ID。
const BITWARDEN_TEAM = 'LTZ2PFU5D6';
const PS = '/bin/ps';
const LSOF = '/usr/sbin/lsof';
const PROC = '/proc';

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
let sessionEpoch = -1; // 已验证的会话所属的设置版本；旧会话不得跨版本复用
let serve = null; // { port, child, token, epoch }
let runtimePwd = ''; // 仅本次插件进程存活的主密码（绝不写盘）
let runtimeApiKey = ''; // 仅本次插件进程存活的 API Key（绝不写盘）
let idleTimer = null;
let outTimer = null;
let encryptProbe = null;
let lastCredentialFallback = false;
let settingsEpoch = 0; // 每次成功保存设置递增，防止异步解锁误用已变更的目标服务端
let unlockQueue = Promise.resolve(); // 同一时刻只允许一条校验→登录→解锁链路操作 CLI
let pendingCa = null; // { id, raw, x509, info, selectedAt }
let secureCacheKeyMem = null; // 仅本次进程持有；只用于 AES-GCM 快照，OS 封装副本单独落盘
let liveCacheAll = null; // 最近一次 listAll 成功后待提交的条目/分组（仅内存）
let liveCacheTrash = null; // 最近一次 listTrash 成功后待提交的回收站（仅内存）
let secureCacheGeneration = 0; // 锁定、设置变更、写操作、缓存失效均递增，使在途列表不能回填旧快照
let secureAllToken = 0; // 仅接受最新发起的 listAll，防止较早请求晚到覆盖新暂存区
let secureTrashToken = 0; // 仅接受最新发起的 listTrash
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

/* ---------------- 系统加密（safeStorage；仅 Windows 可回退 DPAPI） ---------------- */

let safeStorage = null;
try {
  // uTools 跑在 Electron 里；Windows 拿不到时退到 DPAPI。
  const electron = require('electron');
  if (electron && electron.safeStorage && electron.safeStorage.isEncryptionAvailable()) {
    safeStorage = electron.safeStorage;
  }
} catch (_) {}

// 密码含中文、表情或首尾空白：Node 与 Windows PowerShell 之间只传 ASCII Base64，
// 明文按 UTF-16LE 码元编码，不依赖控制台输入/输出的默认代码页或语言区域。
const PS_PROTECT =
  "$ErrorActionPreference='Stop'; $in=[Console]::In.ReadToEnd().Trim(); $text=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($in)); $s=ConvertTo-SecureString -String $text -AsPlainText -Force; try { [Console]::Out.Write((ConvertFrom-SecureString -SecureString $s)) } finally { $s.Dispose() }";
const PS_UNPROTECT =
  "$ErrorActionPreference='Stop'; $h=[Console]::In.ReadToEnd().Trim(); $s=ConvertTo-SecureString -String $h; $b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); try { $plain=New-Object byte[] ($s.Length * 2); [Runtime.InteropServices.Marshal]::Copy($b, $plain, 0, $plain.Length); [Console]::Out.Write([Convert]::ToBase64String($plain)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b); $s.Dispose() }";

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
    // 加密方向输入 ASCII Base64，解密方向输出 ASCII Base64；中间数据同为当前用户 DPAPI 保护的密文。
    // 不在此处对解密后的口令做 trim，首尾空格与换行也是凭据的一部分。
    const input = protect ? Buffer.from(String(text), 'utf16le').toString('base64') : String(text);
    const out = execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', protect ? PS_PROTECT : PS_UNPROTECT], {
      input,
      env: powershellEnv(),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
    });
    const encoded = String(out || '').trim();
    if (protect) return /^(?:[0-9a-f]{2})+$/i.test(encoded) ? encoded : '';
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) return '';
    const raw = Buffer.from(encoded, 'base64');
    if (!raw.length || raw.length % 2 || raw.toString('base64') !== encoded) return '';
    return raw.toString('utf16le');
  } catch (_) {
    return '';
  }
}

function isEncryptedBlob(blob) {
  return !!(blob && typeof blob === 'object' && typeof blob.data === 'string' && blob.data &&
    (blob.enc === 'safe-storage' || blob.enc === 'dpapi'));
}

// Linux 的 basic_text 用硬编码口令伪装加密，不能用来保存密码库主密码。
// 只接受 Electron 明确支持的桌面密钥环；旧 Electron 或无法确认后端时只保留会话内存凭据。
const LINUX_KEYRING_BACKENDS = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']);
function safeStorageUsable() {
  if (!safeStorage || !SUPPORTED_PLATFORM) return false;
  if (!IS_LINUX) return true;
  try {
    if (typeof safeStorage.getSelectedStorageBackend !== 'function') return false;
    return LINUX_KEYRING_BACKENDS.has(String(safeStorage.getSelectedStorageBackend() || '').toLowerCase());
  } catch (_) { return false; }
}

// 返回 { enc, data } | null；加密不可用时绝不退化为明文
function seal(text) {
  const value = String(text == null ? '' : text);
  if (!value) return null;
  if (safeStorageUsable()) {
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
    if (blob.enc === 'safe-storage' && safeStorageUsable()) {
      return safeStorage.decryptString(Buffer.from(blob.data, 'base64'));
    }
    if (blob.enc === 'dpapi') return dpapi(String(blob.data), false);
  } catch (_) {}
  return '';
}

function canEncrypt() {
  if (encryptProbe !== null) return encryptProbe;
  if (!SUPPORTED_PLATFORM || (IS_LINUX && !safeStorageUsable())) { encryptProbe = false; return false; }
  // 探针覆盖非 ASCII 与首尾空白，避免只验证英文数字而漏掉传输编码损坏。
  const sample = 'utools-vault-加密探针-🔐-' + process.pid + ' ';
  const blob = seal(sample);
  encryptProbe = !!(blob && unseal(blob) === sample);
  return encryptProbe;
}

/* ---------------- 配置 ---------------- */
/* ---------------- 系统保护的加密快照 ----------------
 * 仅当用户已启用“记住主密码”、且本机系统加密可用时才写入磁盘。
 * 数据用随机 AES-256-GCM 密钥加密；该密钥只以 OS 保护（safeStorage / Windows DPAPI）封装。
 * 快照绑定设置中的服务端、账号、CLI 路径与哈希、已加密主密码密文；绝不写明文、会话 token 或主密码。
 * 读取只作为标注时间的“旧快照预览”；调用方必须在实时读取失败或锁定时清除预览。
 */
function secureCacheDropKeyMemory() {
  if (secureCacheKeyMem) {
    try { secureCacheKeyMem.fill(0); } catch (_) {}
    secureCacheKeyMem = null;
  }
}

function secureCacheRemoveFile(file) {
  try { fs.rmSync(file, { force: true }); } catch (_) {}
}

function secureCacheInvalidate(opts) {
  const o = opts || {};
  secureCacheGeneration += 1;
  liveCacheAll = null;
  liveCacheTrash = null;
  // 磁盘上只存在认证密文与 OS 封装密钥；清除快照后旧数据不再可读。
  secureCacheRemoveFile(SECURE_CACHE_FILE);
  if (o.removeKey) {
    secureCacheDropKeyMemory();
    secureCacheRemoveFile(SECURE_CACHE_KEY_FILE);
  }
}

function secureCacheIdentity(s) {
  if (!SUPPORTED_PLATFORM || !s || !s.rememberPassword || !s.serverUrl || !s.email || !s.cliPath) return null;
  if (!/^[a-f0-9]{64}$/i.test(String(s.cliHash || ''))) return null;
  const blob = s.secret && s.secret.master;
  if (!isEncryptedBlob(blob)) return null;
  if (blob.enc === 'dpapi' && !IS_WIN) return null;
  if (blob.enc === 'safe-storage' && !safeStorageUsable()) return null;
  const credentialDigest = crypto.createHash('sha256')
    .update(blob.enc + '\0' + blob.data, 'utf8').digest('hex');
  // 内存中保留完整绑定元组；磁盘头只保存不可逆绑定摘要，不写邮箱、地址、路径或密文摘要。
  const tuple = [SECURE_CACHE_VERSION, String(s.serverUrl), String(s.email), String(s.cliPath), String(s.cliHash).toLowerCase(), credentialDigest];
  const binding = crypto.createHash('sha256')
    .update('utools-bitwarden/secure-cache-identity/v1\0' + JSON.stringify(tuple), 'utf8').digest('hex');
  return { v: SECURE_CACHE_VERSION, binding };
}

function secureCacheSameIdentity(a, b) {
  return !!(a && b && a.v === SECURE_CACHE_VERSION && a.binding === b.binding);
}

function secureCacheHeaderValid(h) {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return false;
  if (h.v !== SECURE_CACHE_VERSION || h.alg !== 'aes-256-gcm') return false;
  if (!Number.isSafeInteger(h.savedAt) || h.savedAt <= 0 || h.savedAt > Date.now() + 24 * 3600 * 1000) return false;
  const id = h.identity;
  if (!id || typeof id !== 'object' || Array.isArray(id) || id.v !== SECURE_CACHE_VERSION) return false;
  if (Object.keys(id).length !== 2 || !/^[a-f0-9]{64}$/.test(String(id.binding || ''))) return false;
  return true;
}

// 不直接信任磁盘 JSON 的键顺序：从已校验的固定字段重建 AAD。
function secureCacheAad(header) {
  return Buffer.from(JSON.stringify({
    v: SECURE_CACHE_VERSION,
    alg: 'aes-256-gcm',
    savedAt: header.savedAt,
    identity: { v: SECURE_CACHE_VERSION, binding: header.identity.binding },
  }), 'utf8');
}

function secureCacheWriteAtomic(file, body) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
  try {
    fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try { fs.chmodSync(tmp, 0o600); } catch (_) {}
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch (_) {}
  } catch (e) {
    secureCacheRemoveFile(tmp);
    throw e;
  }
}

function secureCacheKeyAllowed(blob) {
  if (!isEncryptedBlob(blob)) return false;
  if (blob.enc === 'dpapi') return IS_WIN;
  if (blob.enc === 'safe-storage') return safeStorageUsable();
  return false;
}

function secureCacheLoadKey(create) {
  if (secureCacheKeyMem) return secureCacheKeyMem;
  const hadFile = exists(SECURE_CACHE_KEY_FILE);
  if (hadFile) {
    try {
      const obj = JSON.parse(fs.readFileSync(SECURE_CACHE_KEY_FILE, 'utf8').replace(/^\uFEFF/, ''));
      if (!obj || obj.v !== SECURE_CACHE_VERSION || !secureCacheKeyAllowed(obj.wrapped)) throw new Error('bad wrapped key');
      const text = unseal(obj.wrapped);
      if (!/^[A-Za-z0-9_-]{43}$/.test(text)) throw new Error('bad key encoding');
      const key = Buffer.from(text, 'base64url');
      if (key.length !== 32 || key.toString('base64url') !== text) { try { key.fill(0); } catch (_) {} throw new Error('bad key length'); }
      secureCacheKeyMem = key;
      return key;
    } catch (_) {
      // 封装密钥损坏、跨平台/跨用户/密钥环不可用：同时删除密钥与快照，不尝试绕过系统保护。
      secureCacheDropKeyMemory();
      secureCacheRemoveFile(SECURE_CACHE_KEY_FILE);
      secureCacheRemoveFile(SECURE_CACHE_FILE);
      if (!create) return null;
    }
  }
  if (!create) return null;
  const key = crypto.randomBytes(32);
  const text = key.toString('base64url');
  const wrapped = seal(text);
  if (!wrapped || !secureCacheKeyAllowed(wrapped) || unseal(wrapped) !== text) {
    try { key.fill(0); } catch (_) {}
    return null;
  }
  try {
    secureCacheWriteAtomic(SECURE_CACHE_KEY_FILE, JSON.stringify({ v: SECURE_CACHE_VERSION, wrapped }));
  } catch (_) {
    try { key.fill(0); } catch (_) {}
    return null;
  }
  secureCacheKeyMem = key;
  return key;
}

function secureCacheWrite(s) {
  if (!canEncrypt()) return null;
  const identity = secureCacheIdentity(s);
  if (!identity) return null;
  const all = liveCacheAll;
  const trash = liveCacheTrash;
  if (!all || !trash || all.epoch !== settingsEpoch || trash.epoch !== settingsEpoch) return null;
  const key = secureCacheLoadKey(true);
  if (!key) return null;
  const savedAt = Date.now();
  const header = { v: SECURE_CACHE_VERSION, alg: 'aes-256-gcm', savedAt, identity: { v: identity.v, binding: identity.binding } }; // only domain-separated digest
  const iv = crypto.randomBytes(12);
  const plain = Buffer.from(JSON.stringify({
    schema: SECURE_CACHE_VERSION,
    savedAt,
    items: all.items,
    folders: all.folders,
    trash: trash.items,
  }), 'utf8');
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(secureCacheAad(header));
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const body = JSON.stringify({
      header,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: encrypted.toString('base64'),
    });
    if (Buffer.byteLength(body, 'utf8') > SECURE_CACHE_MAX_BYTES) throw new Error('cache too large');
    secureCacheWriteAtomic(SECURE_CACHE_FILE, body);
    return { ok: true, savedAt, bytes: encrypted.length };
  } catch (_) {
    // 写入/序列化失败不能留下半套密文或孤立封装密钥。
    secureCacheInvalidate({ removeKey: true });
    return null;
  } finally {
    try { plain.fill(0); } catch (_) {}
  }
}

function secureCacheDecodeB64(text, expectedLen) {
  if (typeof text !== 'string' || !text) return null;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) return null;
  const raw = Buffer.from(text, 'base64');
  if (expectedLen !== undefined && raw.length !== expectedLen) return null;
  if (raw.toString('base64') !== text) return null;
  return raw;
}

function secureCacheReadObject() {
  const s = readSettings();
  const identity = secureCacheIdentity(s);
  if (!identity) {
    secureCacheInvalidate({ removeKey: true });
    return { ok: false, reason: 'unavailable' };
  }
  if (!exists(SECURE_CACHE_FILE)) {
    // 无快照时不留无主密钥；正常写快照时会生成成对文件。
      secureCacheDropKeyMemory();
      secureCacheRemoveFile(SECURE_CACHE_KEY_FILE);
      return { ok: false, reason: 'empty' };
  }
  try {
    const st = fs.statSync(SECURE_CACHE_FILE);
    if (!st.isFile() || st.size <= 0 || st.size > SECURE_CACHE_MAX_BYTES) throw new Error('bad cache size');
    const obj = JSON.parse(fs.readFileSync(SECURE_CACHE_FILE, 'utf8').replace(/^\uFEFF/, ''));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !secureCacheHeaderValid(obj.header)) throw new Error('bad header');
    if (!secureCacheSameIdentity(obj.header.identity, identity)) {
      secureCacheInvalidate({ removeKey: true });
      return { ok: false, reason: 'identity' };
    }
    const iv = secureCacheDecodeB64(obj.iv, 12);
    const tag = secureCacheDecodeB64(obj.tag, 16);
    const data = secureCacheDecodeB64(obj.data);
    if (!iv || !tag || !data || !data.length) throw new Error('bad envelope');
    const key = secureCacheLoadKey(false);
    if (!key) throw new Error('missing key');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(secureCacheAad(obj.header));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]);
    try {
      const payload = JSON.parse(plain.toString('utf8'));
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
          payload.schema !== SECURE_CACHE_VERSION || payload.savedAt !== obj.header.savedAt ||
          !Array.isArray(payload.items) || !Array.isArray(payload.folders) || !Array.isArray(payload.trash)) {
        throw new Error('bad payload');
      }
      return { ok: true, savedAt: obj.header.savedAt, items: payload.items, folders: payload.folders, trash: payload.trash };
    } finally {
      try { plain.fill(0); } catch (_) {}
    }
  } catch (_) {
    secureCacheInvalidate({ removeKey: true });
    return { ok: false, reason: 'invalid' };
  }
}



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
      // 旧版 Windows DPAPI 密文迁移到 macOS / Linux 后无法解开；Linux 未能确认真实密钥环时，
      // 也不能把旧版 basic_text 密文继续当成可用的加密存储。只在读取时清除这些不适用密文。
      if ((raw.enc === 'dpapi' && !IS_WIN) || (IS_LINUX && !safeStorageUsable())) dirty = true;
      else secret[key] = raw;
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
  sessionEpoch = -1;
}

function clearRuntimeSecrets() {
  secureCacheDropKeyMemory();
  secureCacheGeneration += 1;
  liveCacheAll = null;
  liveCacheTrash = null;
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
    if (bin && !isCliStorageShape(bin)) throw new Error('Bitwarden CLI 只接受本机原生可执行文件：' + CLI_LABEL);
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
  settingsEpoch += 1;
  // 地址、账号、CLI/CA 或“记住主密码”任一保存变更后，旧快照一律作废（包括封装密钥）。
  secureCacheInvalidate({ removeKey: true });
  writeRuntime({ lastServer: '', lastUnlock: 0 });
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

// 已绑定路径的存储形状；原生格式、发行者（如平台支持）与完整性还须在选定/执行前核验。
// POSIX 上允许用户重命名官方原生二进制；自动发现仍只检查常见安装位置的 bw。
function isCliStorageShape(p) {
  const raw = String(p || '');
  if (!raw || /[\x00-\x1f]/.test(raw) || !path.isAbsolute(raw)) return false;
  return IS_WIN ? /\.exe$/i.test(raw) : true;
}

// 只读取文件头，不在判断阶段执行目标程序。Linux 和 macOS 拒绝裸脚本和解释器包装器。
function nativeCliFormat(file) {
  if (IS_WIN) return /\.exe$/i.test(String(file || '')) ? '便携式可执行文件（PE）' : '';
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(4);
    if (fs.readSync(fd, head, 0, 4, 0) !== 4) return '';
    if (IS_LINUX) {
      const elf = head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46;
      return elf ? 'ELF 原生可执行文件' : '';
    }
    if (IS_MAC) {
      const be = head.readUInt32BE(0);
      const le = head.readUInt32LE(0);
      const mach = [0xfeedface, 0xfeedfacf, 0xcafebabe, 0xcafebabf];
      return mach.includes(be) || mach.includes(le) ? 'Mach-O 原生可执行文件' : '';
    }
    return '';
  } catch (_) { return ''; }
  finally { if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} } }
}

function pushLocalPath(list, seen, value, requireBwName) {
  const raw = typeof value === 'string' ? value.trim().replace(/^"+|"+$/g, '') : '';
  if (!isCliStorageShape(raw)) return;
  if (requireBwName && path.basename(raw) !== CLI_NAME) return;
  const key = IS_WIN ? normExe(raw) : path.resolve(raw);
  if (seen.has(key)) return;
  seen.add(key);
  list.push(raw);
}

// 自动探测只产生候选，不自动信任；执行 --version 之前必须逐个通过 verifyCliBinary。
// Linux 没有统一的厂家代码签名，且受审核限制：不扫描 PATH 中未绑定的程序，由用户手动选定原生 bw 后绑定。
// macOS 也只检查常见安装目录及手动选定的路径，核验官方 Developer ID 与运行时保护后再执行。
function localCliCandidates(s) {
  const out = [];
  const seen = new Set();
  // 已核实摘要的绑定由 detectCli 单独处理。Linux 不因文件被改写就自动重验并重新绑定；
  // 能在 Linux 使用的只有用户通过原生选框重新确认的二进制。
  if (IS_LINUX) return out;
  pushLocalPath(out, seen, s && s.cliPath, false);
  const env = process.env || {};
  const dirs = IS_WIN
    ? [
        path.join(HOME, '.utools-vault', 'bin'),
        path.join(HOME, 'AppData', 'Local', 'Bitwarden CLI'),
        path.join(HOME, 'AppData', 'Local', 'Programs', 'Bitwarden CLI'),
        path.join(env.ProgramFiles || 'C:\\Program Files', 'Bitwarden CLI'),
        path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Bitwarden CLI'),
      ]
    : [
        path.join(HOME, '.utools-vault', 'bin'),
        '/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin',
        path.join(HOME, '.local', 'bin'),
      ];
  dirs.forEach((dir) => pushLocalPath(out, seen, path.join(dir, CLI_NAME), true));
  const pathValue = env.PATH || env.Path || '';
  String(pathValue).split(IS_WIN ? ';' : ':').forEach((dir) => {
    // 空项、相对目录不作为可执行候选，避免把当前目录误当成可信安装位置。
    if (!dir || !path.isAbsolute(dir)) return;
    pushLocalPath(out, seen, path.join(dir, CLI_NAME), true);
  });
  return out;
}

function detectCli() {
  const s = readSettings();
  let selected = '';
  if (isCliStorageShape(s.cliPath) && /^[a-f0-9]{64}$/i.test(s.cliHash || '') && exists(s.cliPath)) {
    try {
      const real = fs.realpathSync(s.cliPath);
      if (isCliStorageShape(real) && nativeCliFormat(real) && fileSha256Sync(real) === s.cliHash.toLowerCase()) selected = real;
    } catch (_) {}
  }
  const hints = [];
  const seen = new Set();
  for (const p of localCliCandidates(s)) {
    try {
      if (!exists(p)) continue;
      const real = fs.realpathSync(p);
      const key = IS_WIN ? normExe(real) : path.resolve(real);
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
        status: 'already', stage: 'done', message: '已检测到通过哈希绑定的 ' + CLI_LABEL + '，无需重新扫描',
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
    const key = IS_WIN ? normExe(real) : path.resolve(real);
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
      message: '已自动识别并校验 ' + CLI_LABEL + ' ' + verified.version + '，已绑定路径与文件 SHA-256',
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
  const message = firstFailure || (IS_LINUX
    ? '未发现已绑定的原生 bw。请点击「选择 CLI 文件…」手动选择官方 Linux ELF 可执行文件；首次运行后绑定其 SHA-256。'
    : '未检测到本机可用的 ' + CLI_LABEL);
  if (alive()) updateAutoCli({
    status: 'failure', stage: 'failed', index: candidates.length, total: candidates.length,
    error: message, message: '自动识别失败：' + message,
  });
  return { ok: false, detected: false, path: '', message };
}

function cliPath() {
  const p = detectCli().path;
  if (!p) throw new Error('还没有选定可用的 Bitwarden CLI（' + CLI_LABEL + '）。请到「设置」里用原生选择框选定 ' + CLI_LABEL + '，并保留已绑定的文件。');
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

function fileSha256Sync(file) {
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error('不是文件');
  // 绑定值不能按 mtime/size 缓存：同一大小的原地改写可以保持这些元数据不变。
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function verifyCliBinary(input, onStage) {
  const stage = (name, message) => {
    if (typeof onStage !== 'function') return;
    try { onStage(name, message); } catch (_) {}
  };
  let real = '';
  try {
    if (!SUPPORTED_PLATFORM) return { ok: false, message: '当前平台不受支持，仅支持 Windows、macOS 与 Linux' };
    if (!isCliStorageShape(input)) return { ok: false, message: '请通过原生文件对话框选择绝对路径下的本地 ' + CLI_LABEL + '；不接受转发脚本' };
    const st = fs.statSync(input);
    if (!st.isFile()) return { ok: false, message: '所选路径不是文件' };
    real = fs.realpathSync(input);
    if (!isCliStorageShape(real)) return { ok: false, message: '重解析后的目标不是有效的原生 CLI 路径' };
    if (!nativeCliFormat(real)) return { ok: false, message: '所选文件不是当前平台的原生可执行文件（仅接受 ' + CLI_LABEL + '，拒绝脚本或解释器包装器）' };
    if (!IS_WIN) fs.accessSync(real, fs.constants.X_OK);
  } catch (_) {
    return { ok: false, message: '所选文件不存在或无法读取' };
  }
  // 先验发行者（平台支持时），再执行 --version；POSIX 的 CLI 文件直接以固定参数启动，不经过 shell。
  try {
    let subject = '';
    let publisherVerified = false;
    if (IS_WIN) {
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
      if (!sig || sig.status !== 'Valid') return { ok: false, message: CLI_LABEL + ' 的 Authenticode 签名无效或不受当前系统信任' };
      subject = String(sig.subject || '');
      if (!/CN\s*=\s*"?Bitwarden,?\s+Inc\.?"?(?:\s*,|\s*$)/i.test(subject)) {
        return { ok: false, message: CLI_LABEL + ' 的签名发行者不是 Bitwarden Inc.：' + subject.slice(0, 120) };
      }
      publisherVerified = true;
    } else if (IS_MAC) {
      stage('signature', '正在核验 macOS Developer ID 签名与 Bitwarden 发行者');
      // 仅接受 Bitwarden 这项明确的发行者要求；不联网公证，不按任意有效 Apple 签名放行。
      // --verify 的退出码表示签名与要求实际通过；--display 仅核对身份与 Hardened Runtime。
      const requirement = 'identifier "bw" and anchor apple generic and certificate leaf[subject.OU] = "' + BITWARDEN_TEAM + '" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.CN] = "Developer ID Application: Bitwarden Inc. (' + BITWARDEN_TEAM + ')"';
      await runFile(CODESIGN, ['--verify', '--strict', '--verbose=4', '--test-requirement=' + requirement, real], { timeout: 15000, maxBuffer: 64 * 1024 });
      const display = await runFile(CODESIGN, ['--display', '--verbose=4', real], { timeout: 15000, maxBuffer: 64 * 1024 });
      const details = String(display.stderr || '') + '\n' + String(display.stdout || '');
      const authority = /^Authority=([^\r\n]+)$/m.exec(details);
      const codeDir = /^CodeDirectory .*flags=([^\r\n]+)$/m.exec(details);
      const official = 'Developer ID Application: Bitwarden Inc. (' + BITWARDEN_TEAM + ')';
      if (!details || !authority || authority[1].trim() !== official) {
        return { ok: false, message: 'macOS CLI 的发行者不是官方 Bitwarden Developer ID Application 签名' };
      }
      if (!codeDir || !/\bruntime\b/.test(codeDir[1])) return { ok: false, message: 'macOS CLI 的 Developer ID 签名未启用 Hardened Runtime' };
      subject = official;
      publisherVerified = true;
    } else if (IS_LINUX) {
    } else {
      return { ok: false, message: '当前平台不受支持，仅支持 Windows、macOS 与 Linux' };
    }
    stage('version', '正在运行 --version 检查版本');
    const verOut = await runFile(real, ['--version'], { timeout: 15000 });
    const version = String(verOut.stdout || '').trim();
    if (!/^\d+\.\d+\.\d+/.test(version)) return { ok: false, message: CLI_LABEL + ' --version 返回异常：' + version.slice(0, 120) };
    const sha256 = fileSha256Sync(real);
    return { ok: true, path: real, version, subject, sha256, publisherVerified };
  } catch (e) {
    return { ok: false, message: '无法验证 ' + CLI_LABEL + ' 的' + (IS_LINUX ? '原生格式或版本' : '签名或版本') + '：' + (e && e.message || e) };
  }
}

/* ---------------- CLI ---------------- */
function cli(args, extraEnv) {
  return new Promise((resolve, reject) => {
    const bin = cliPath();
    if (!isCliStorageShape(bin) || !nativeCliFormat(bin)) return reject(new Error('拒绝执行非当前平台原生格式或未绑定的 CLI 路径'));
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
    lockNow({ keepSecureCache: true }).catch(() => {});
  }, IDLE_LOCK_MS);
  if (idleTimer.unref) idleTimer.unref();
}

async function lockNow(opts) {
  stopServe();
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (outTimer) { clearTimeout(outTimer); outTimer = null; }
  clearRuntimeSecrets();
  // 显式锁定清除磁盘快照；自动空闲/退后台只清内存与界面，保留系统保护密文供下次安全预览。
  if (!(opts && opts.keepSecureCache)) secureCacheInvalidate({ removeKey: true });
  for (const cb of lockListeners) {
    try { cb(); } catch (_) {}
  }
  return { ok: true };
}

// 仅用于比较地址字符串：与保存设置的口径一致（不改变路径大小写或查询内容），不用于发起请求。
function canonicalServerUrl(raw) {
  const value = String(raw == null ? '' : raw).trim();
  if (!value) return '';
  try {
    const u = new URL(value);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.search || u.hash) return '';
    return u.href.replace(/\/+$/, '');
  } catch (_) {
    return '';
  }
}

function serverVerifyError(message, cause) {
  const e = new Error(message);
  e.code = 'SERVER_VERIFY_FAILED';
  e.nonRetryable = true;
  if (cause) e.cause = cause;
  return e;
}

function reasonText(e) {
  const text = String((e && e.message) || e || '未知错误').replace(/\s+/g, ' ').trim();
  return text.length > 300 ? text.slice(0, 300) + '…' : text;
}

// epoch 可限定为某次操作：设置已变更后，迟到的旧操作不能清除新连接刚写入的证明。
function clearServerProof(epoch) {
  if (epoch !== undefined && epoch !== settingsEpoch) return;
  writeRuntime({ lastServer: '', lastUnlock: 0 });
}

// 保存设置会让此前捕获的 epoch 失效；旧操作不得继续登录、启动服务或返回数据。
function assertSettingsCurrent(epoch) {
  if (epoch !== settingsEpoch) {
    throw serverVerifyError('连接设置已变更，本次操作已中止。请重新连接并核实服务端地址。');
  }
}

// 只读取 CLI 当前配置，不写文件、不登录。输出不是唯一一条有效地址时按“无法确认”处理。
async function readCliServer() {
  try {
    const out = String((await cli(['config', 'server'])) || '').replace(/^\uFEFF/, '').trim();
    const lines = out.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (lines.length !== 1) return { ok: false, error: 'CLI 没有返回唯一的服务端地址' };
    const actual = canonicalServerUrl(lines[0]);
    return actual ? { ok: true, value: actual } : { ok: false, error: 'CLI 返回的服务端地址为空或格式异常' };
  } catch (e) {
    return { ok: false, error: reasonText(e) };
  }
}

// 切换与核实均不使用密码或会话。任何失败都抛不可重试错误；调用方不得继续登录或解锁。
async function ensureCliServer(target, epoch) {
  const want = canonicalServerUrl(target);
  if (!want) {
    throw serverVerifyError('无法确认 Bitwarden CLI 服务端：插件中选择的服务端地址无效。已中止登录与解锁。');
  }
  const before = await readCliServer();
  if (before.ok && before.value === want) return want;

  // 切换前先清掉旧的地址记录；后续只有完整核实并解锁成功才写入新记录。
  clearServerProof(epoch);
  try {
    await cli(['config', 'server', target]);
  } catch (e) {
    clearServerProof(epoch);
    throw serverVerifyError(
      '切换 Bitwarden CLI 服务端失败：' + reasonText(e) +
      '。已中止登录与解锁，不会在旧服务端上继续操作；请核实 CLI 登录状态（必要时在旧服务端执行 bw logout）、网络或证书后重试。', e
    );
  }

  const after = await readCliServer();
  if (!after.ok) {
    clearServerProof(epoch);
    throw serverVerifyError(
      '无法核实 Bitwarden CLI 的实际服务端：' + after.error +
      '。已中止登录与解锁，不会读取或写入任何密码库。', after.error
    );
  }
  if (after.value !== want) {
    clearServerProof(epoch);
    throw serverVerifyError(
      'Bitwarden CLI 服务端校验不一致：选择的是 ' + want + '，CLI 实际仍为 ' + after.value +
      '。已中止登录与解锁，不会记录新地址，也不会访问旧密码库。', null
    );
  }
  return after.value;
}

// force 跳过内存会话复用；epoch 在调用时捕获，排队期间保存设置会让旧请求直接中止。
function unlock(force, expectedEpoch) {
  const epoch = expectedEpoch === undefined ? settingsEpoch : expectedEpoch;
  const run = unlockQueue.catch(() => {}).then(() => {
    assertSettingsCurrent(epoch);
    return unlockOnce(!!force, epoch);
  });
  unlockQueue = run.catch(() => {});
  return run;
}

async function unlockOnce(force, epoch) {
  if (!force && session && sessionEpoch === epoch && Date.now() - sessionAt < 10 * 3600 * 1000) {
    armIdle();
    return session;
  }
  // 每次真实解锁都从空会话开始；核实失败时旧会话也绝不能被后续调用沿用。
  stopServe();
  clearServerProof(epoch);
  const s = readSettings();
  const target = canonicalServerUrl(s.serverUrl);
  if (!target) throw new Error('还没有配置有效的服务端地址，请先在「设置」里填写。');
  const pwd = masterPassword();
  if (!pwd) throw new Error('还没有配置主密码，请先在「设置」里填写。');

  const stillCurrent = () => {
    assertSettingsCurrent(epoch);
  };

  // 先核实实际地址，再登录、解锁；运行记录只是结果，绝不用来跳过核实。
  const verified = await ensureCliServer(target, epoch);
  stillCurrent();

  // 登录/再次解锁前重新读回 CLI 的实际地址，避免等待期间外部改动让凭据发往别处。
  const requireSameServer = async (phase) => {
    stillCurrent();
    const seen = await readCliServer();
    if (!seen.ok || seen.value !== verified) {
      clearServerProof(epoch);
      throw serverVerifyError(
        phase + '前复核 Bitwarden CLI 实际服务端失败：' +
        (seen.ok ? '当前为 ' + seen.value + '，不是 ' + verified : seen.error) +
        '。已中止登录与解锁，不会开放密码库读写。', null
      );
    }
    stillCurrent();
  };

  const doUnlock = async () =>
    String(await cli(['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], { BW_PASSWORD: pwd })).trim();

  let token = '';
  try {
    try {
      token = await doUnlock();
    } catch (e) {
      if (!/not logged in/i.test((e && e.message) || '')) throw e;
      await requireSameServer('登录');
      const key = apiKey();
      if (s.email && key) {
        await cli(['login', '--apikey'], { BW_CLIENTID: s.clientId || '', BW_CLIENTSECRET: key });
      } else if (s.email) {
        // 密码只走环境变量，不出现在命令行参数或进程列表里。
        await cli(['login', s.email, '--passwordenv', 'BW_PASSWORD', '--raw'], { BW_PASSWORD: pwd });
      } else {
        throw new Error('未登录 Bitwarden CLI，且没有可用的登录凭据。');
      }
      await requireSameServer('登录后解锁');
      token = await doUnlock();
    }
  } catch (e) {
    // 即使登录/解锁以普通 CLI 错误失败，保存设置后的旧调用也必须报告本次变更并中止。
    stillCurrent();
    throw e;
  }
  stillCurrent();
  if (!token) throw new Error('解锁返回空会话');
  // 解锁完成到交给本地服务之间再核对一次，防止等待期间外部改动 CLI 服务端配置。
  const finalCheck = await readCliServer();
  stillCurrent();
  if (!finalCheck.ok || finalCheck.value !== verified) {
    // 只丢弃本次仍有效的会话；已切换到新设置的调用由新操作自行管理，不能被迟到结果误停。
    if (epoch === settingsEpoch) stopServe();
    clearServerProof(epoch);
    throw serverVerifyError(
      '解锁后复核 Bitwarden CLI 实际服务端失败：' + (finalCheck.ok ? '当前为 ' + finalCheck.value + '，不是 ' + verified : finalCheck.error) +
      '。已丢弃本次会话，不会开放密码库读写。', null
    );
  }
  stillCurrent();
  session = token;
  sessionAt = Date.now();
  sessionEpoch = epoch;
  writeRuntime({ lastServer: verified, lastUnlock: sessionAt });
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
  if (!child || !child.pid || child.bwExited) return;
  if (!IS_WIN) {
    // POSIX 服务由 Node 以 detached 启动，成为独立会话及进程组领队（PGID = PID）。
    // bwPGID 仅由 spawnServe 在刚创建子进程时标记；先按组回收，再直接终止 handle。
    if (Number.isSafeInteger(child.bwPGID) && child.bwPGID === child.pid) signalOwnedGroupPGID(child.pid);
    try { child.kill('SIGKILL'); } catch (_) {}
    return;
  }
  try { child.kill(); } catch (_) {}
  try { spawn(TASKKILL, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch (_) {}
}

function normExe(p) {
  try {
    // 仅 Windows 路径不区分大小写；POSIX 上保留真实目录名大小写，避免把不同文件当成同一个。
    const raw = String(p || '');
    if (!IS_WIN) return path.resolve(raw);
    const lower = path.resolve(raw).toLowerCase();
    try { return fs.realpathSync.native(lower).toLowerCase(); } catch (_) { return lower; }
  } catch (_) { return ''; }
}

// Linux /proc 的 TCP 表按主机字节序显示 IPv4；只接受回环或通配监听的 LISTEN inode。
function parseProcTcpListeners(table, port, v6) {
  const inodes = new Set();
  for (const line of String(table || '').split(/\r?\n/).slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 10 || f[3] !== '0A' || !/^[0-9A-Fa-f]+:[0-9A-Fa-f]+$/.test(f[1])) continue;
    const pair = f[1].split(':');
    if (parseInt(pair[1], 16) !== port) continue;
    const ip = pair[0].toLowerCase();
    if (v6) {
      // ::1 通常为 00000000000000000000000001000000；允许通配 ::；IPv4 映射仅 127.*。
      const mapped = /^0000000000000000ffff0000([0-9a-f]{8})$/.exec(ip);
      const isV4Loopback = mapped && mapped[1].slice(6) === '7f';
      if (ip !== '00000000000000000000000000000000' && ip !== '00000000000000000000000001000000' && ip !== '00000000000000000000000000000001' && !isV4Loopback) continue;
    } else if (ip !== '0100007f' && ip !== '00000000') continue;
    inodes.add(f[9]);
  }
  return inodes;
}

function inspectOwnedProcess(pid, port) {
  return new Promise((resolve) => {
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid || !Number.isInteger(port) || port <= 0) return resolve(null);
    if (IS_LINUX) {
      try {
        // /proc 属于当前进程所在 PID 命名空间；无法证明进程组领队属于受检 PID 时不清理。
        const proc = PROC + '/' + pid;
        const exe = fs.readlinkSync(proc + '/exe').replace(/ \(deleted\)$/, '');
        const argv = fs.readFileSync(proc + '/cmdline');
        if (!argv.length || argv[argv.length - 1] !== 0 || argv.length > 131072) return resolve(null);
        const cmd = argv.subarray(0, -1).toString('utf8').split('\0').join(' ');
        const stat = fs.readFileSync(proc + '/stat', 'utf8');
        const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
        const pgrp = Number(fields[2]);
        const startTicks = Number(fields[19]);
        const sysStat = fs.readFileSync(PROC + '/stat', 'utf8');
        const boot = /^btime\s+([0-9]+)$/m.exec(sysStat);
        if (!boot || !Number.isSafeInteger(startTicks) || startTicks < 0 || pgrp !== pid) return resolve(null);
        const startMs = Math.round((Number(boot[1]) + startTicks / 100) * 1000);
        const tcp = fs.readFileSync(PROC + '/net/tcp', 'utf8');
        let tcp6 = '';
        try { tcp6 = fs.readFileSync(PROC + '/net/tcp6', 'utf8'); } catch (_) {}
        const inodes = new Set([...parseProcTcpListeners(tcp, port, false), ...parseProcTcpListeners(tcp6, port, true)]);
        let listening = false;
        for (const fd of fs.readdirSync(proc + '/fd')) {
          try {
            const link = /^socket:\[([0-9]+)\]$/.exec(fs.readlinkSync(proc + '/fd/' + fd));
            if (link && inodes.has(link[1])) { listening = true; break; }
          } catch (_) {}
        }
        return resolve({ pid, exe, cmd, startMs, listening, pgrp });
      } catch (_) { return resolve(null); }
    }
    if (IS_MAC) {
      // macOS 用 ps 的 PGID、已运行秒数与命令确认进程身份，用 lsof 查该 PID 实际持有的监听端点。
      // 不从无时区的 lstart 文本猜日期；etime 是经过秒数，startedAt 只作 ±15 秒的归属校验。
      // comm 与 args 分两次读取：comm 可能包含带空格的路径，不能按空白把它和 args 拼在一起切分。
      const observedAt = Date.now();
      const oneLine = (text) => {
        const rows = String(text || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
        return rows.length === 1 ? rows[0] : '';
      };
      runFile(PS, ['-ww', '-o', 'pid=,pgid=,etime=,stat=,comm=', '-p', String(pid)], { timeout: 5000, maxBuffer: 256 * 1024 })
        .then(async (psOut) => {
          const line = oneLine(psOut.stdout);
          const first = /^\s*(\d+)\s+(\d+)\s+(\d+(?:[-:]\d+){1,3})\s+(\S+)\s+(.+)$/.exec(line);
          if (!first || Number(first[1]) !== pid || Number(first[2]) !== pid) return null;
          if (first[4].startsWith('Z')) return null;
          const elapsed = first[3].split(/[-:]/).map(Number);
          if (!elapsed.length || elapsed.some((n) => !Number.isFinite(n) || n < 0)) return null;
          let elapsedSec = 0;
          if (first[3].includes('-')) {
            if (elapsed.length !== 4 || !elapsed.slice(1, 3).every((n) => n < 60)) return null;
            elapsedSec = elapsed[0] * 86400 + elapsed[1] * 3600 + elapsed[2] * 60 + elapsed[3];
          } else if (elapsed.length === 3 && elapsed[1] < 60 && elapsed[2] < 60) {
            elapsedSec = elapsed[0] * 3600 + elapsed[1] * 60 + elapsed[2];
          } else if (elapsed.length === 2 && elapsed[1] < 60) {
            elapsedSec = elapsed[0] * 60 + elapsed[1];
          } else return null;
          const exe = first[5].trim();
          if (!exe.startsWith('/')) return null;
          const argsOut = await runFile(PS, ['-ww', '-o', 'args=', '-p', String(pid)], { timeout: 5000, maxBuffer: 256 * 1024 });
          const cmd = oneLine(argsOut.stdout);
          if (!cmd) return null;
          const lsofOut = await runFile(LSOF, ['-nP', '-a', '-p', String(pid), '-iTCP:' + port, '-sTCP:LISTEN', '-Fn'], { timeout: 5000, maxBuffer: 512 * 1024 });
          for (const row of String(lsofOut.stdout || '').split(/\r?\n/)) {
            if (!row.startsWith('n') || !row.endsWith(':' + port)) continue;
            const host = row.slice(1, -(String(port).length + 1));
            if (host === '127.0.0.1' || host === '[*]' || host === '*') {
              return { pid, exe, cmd, startMs: observedAt - elapsedSec * 1000, listening: true, pgrp: Number(first[2]) };
            }
          }
          return null;
        })
        .then((found) => resolve(found), () => resolve(null));
      return;
    }
    if (!IS_WIN) return resolve(null);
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
    // runtime.json 只是线索：核对真实可执行文件、命令行、启动时间与监听者后才清理。
    const info = await inspectOwnedProcess(pid, port);
    if (!info || Number(info.pid) !== pid || !info.listening) return;
    if (!info.exe || normExe(info.exe) !== normExe(selected)) return;
    if (!Number.isFinite(Number(info.startMs)) || Math.abs(Number(info.startMs) - startedAt) > 15000) return;
    const cmd = String(info.cmd || '');
    if (!/(?:^|\s)serve(?:\s|$)/i.test(cmd)) return;
    if (!new RegExp('--port\\s+"?' + port + '(?=\\s|"|$)', 'i').test(cmd)) return;
    if (!/--host(?:name)?\s+"?127\.0\.0\.1(?=\s|"|$)/i.test(cmd)) return;
    if (!IS_WIN) {
      // Linux /proc 与 macOS ps 都先核对 PGID = PID，才向这一已核实的自有进程组发送 SIGKILL。
      if (Number(info.pgrp) !== pid) return;
      signalOwnedGroupPGID(pid);
    } else {
      await new Promise((resolve) => {
        try { execFile(TASKKILL, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => resolve()); }
        catch (_) { resolve(); }
      });
    }
    for (let i = 0; i < 8 && (await tcpBusy(port)); i++) await new Promise((r) => setTimeout(r, 150));
  } catch (_) {}
}

async function spawnServe(order, token, rt, epoch) {
  assertSettingsCurrent(epoch);
  await killStaleServe(rt);
  assertSettingsCurrent(epoch);
  for (const port of order) {
    assertSettingsCurrent(epoch);
    if (await tcpBusy(port)) continue;
    const bin = cliPath();
    const startedAt = Date.now();
    const child = spawn(bin, ['serve', '--port', String(port), '--hostname', HOST], {
      env: cliEnv({ BW_SESSION: token }),
      stdio: 'ignore',
      windowsHide: true,
      detached: true,
    });
    if (!IS_WIN && child && child.pid) child.bwPGID = child.pid;
    child.on('error', () => {});
    try { child.unref(); } catch (_) {}
    child.on('exit', () => {
      child.bwExited = true;
      if (serve && serve.child === child) serve = null;
    });
    let handedOff = false;
    try {
      if (await waitReady(port, token, 15000)) {
        assertSettingsCurrent(epoch);
        serve = { port, child, token, epoch };
        handedOff = true;
        writeRuntime({ port, pid: child.pid, exe: bin, startedAt, lastServe: Date.now() });
        return port;
      }
      assertSettingsCurrent(epoch);
    } finally {
      // 等待启动时设置已变更：此子进程尚未登记，必须连同其进程树一并回收。
      if (!handedOff) killTree(child);
    }
  }
  return 0;
}

function signalOwnedGroupPGID(pid) {
  // 只能用于已确认属于插件的独立会话领队（POSIX 中 led independently 时 PGID = PID）。
  try { process.kill(-pid, 'SIGKILL'); return true; } catch (_) { return false; }
}

async function ensureServe(force) {
  const epoch = settingsEpoch;
  assertSettingsCurrent(epoch);
  if (!force && serve && serve.child && !serve.child.killed && serve.epoch === epoch) return serve.port;
  const rt = readRuntime();
  const order = [];
  if (rt.port && PORTS.indexOf(rt.port) >= 0) order.push(rt.port);
  PORTS.forEach((x) => { if (order.indexOf(x) < 0) order.push(x); });
  if (!force && session && sessionEpoch === epoch) {
    for (const port of order) {
      assertSettingsCurrent(epoch);
      const ready = await waitReady(port, session, 500);
      assertSettingsCurrent(epoch);
      if (ready) {
        writeRuntime({ port });
        serve = { port, child: serve ? serve.child : null, token: session, epoch };
        armIdle();
        return port;
      }
    }
    const reused = await spawnServe(order, session, rt, epoch);
    if (reused) {
      assertSettingsCurrent(epoch);
      armIdle();
      return reused;
    }
    session = null;
    sessionAt = 0;
    sessionEpoch = -1;
  }
  const token = await unlock(force, epoch);
  assertSettingsCurrent(epoch);
  for (const port of order) {
    assertSettingsCurrent(epoch);
    const ready = await waitReady(port, token, 400);
    assertSettingsCurrent(epoch);
    if (ready) {
      writeRuntime({ port });
      serve = { port, child: serve ? serve.child : null, token, epoch };
      armIdle();
      return port;
    }
  }
  const port = await spawnServe(order, token, rt, epoch);
  if (port) {
    assertSettingsCurrent(epoch);
    armIdle();
    return port;
  }
  throw new Error('bw serve 启动失败（端口都被占用）');
}


async function api(method, urlPath, body, retried) {
  armIdle();
  const epoch = settingsEpoch;
  let port;
  let token;
  try {
    port = await ensureServe(false);
    assertSettingsCurrent(epoch);
    token = session || (await unlock(false, epoch));
    assertSettingsCurrent(epoch);
  } catch (e) {
    if (retried || (e && e.nonRetryable)) throw e;
    assertSettingsCurrent(epoch);
    stopServe();
    return api(method, urlPath, body, true);
  }
  let r;
  try {
    r = await httpReq(port, method, urlPath, token, body);
  } catch (e) {
    assertSettingsCurrent(epoch);
    if (retried) throw e;
    stopServe();
    return api(method, urlPath, body, true);
  }
  assertSettingsCurrent(epoch);
  if (r.code === 401 || r.code === 403) {
    if (retried) throw new Error('鉴权失败（HTTP ' + r.code + '）');
    stopServe();
    await unlock(true, epoch);
    assertSettingsCurrent(epoch);
    return api(method, urlPath, body, true);
  }
  let parsed = null;
  try { parsed = r.body ? JSON.parse(r.body) : null; } catch (_) {}
  const msg = parsed && parsed.message ? String(parsed.message) : '';
  if (parsed && parsed.success === false && /lock|unauthor|invalid|re-?auth|session/i.test(msg) && !retried) {
    stopServe();
    await unlock(true, epoch);
    assertSettingsCurrent(epoch);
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
// 自动识别只复制到插件托管的 trusted-ca.pem 并写入插件配置，不修改系统信任库。
// Windows 手动确认沿用当前用户 Root 导入；macOS/Linux 仅对插件 CLI 子进程与图标请求生效。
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
    const key = IS_WIN ? path.resolve(raw).toLowerCase() : path.resolve(raw);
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
      if ((IS_WIN ? path.resolve(candidate).toLowerCase() : path.resolve(candidate)) !== (IS_WIN ? path.resolve(MANAGED_CA_FILE).toLowerCase() : path.resolve(MANAGED_CA_FILE))) {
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
      const message = cli.message || '未检测到本机可用的 ' + CLI_LABEL;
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
      : '自动识别失败：未能找到通过' + CLI_VERIFY_SUMMARY + '校验的 Bitwarden CLI';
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
    const remember = !!s.rememberPassword && encrypted;
    const storedMaster = remember && isEncryptedBlob(secret.master);
    const storedApi = remember && isEncryptedBlob(secret.apiKey);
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
      platform: PLATFORM,
      platformLabel: PLATFORM_LABEL,
      cliLabel: CLI_LABEL,
      cliVerify: CLI_VERIFY_SUMMARY,
      cliPublisher: CLI_PUBLISHER_LABEL,
      cliPublisherVerified: IS_WIN || IS_MAC,
      caSystemStore: IS_WIN,
      caTrustLabel: CA_TRUST_LABEL,
      credentialProtection: CREDENTIAL_PROTECTION_LABEL,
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

  // 只读当前用户系统保护下的加密快照；返回的明文仅交给界面标明“预览”并等待实时复核。
  readSecureCache() {
    const t0 = Date.now();
    try {
      const r = secureCacheReadObject();
      return Object.assign({ ms: Date.now() - t0 }, r);
    } catch (_) {
      secureCacheInvalidate({ removeKey: true });
      return { ok: false, reason: 'invalid', ms: Date.now() - t0 };
    }
  },

  // 供界面在实时读取失败或退出预览时清除系统保护下的旧快照与内存密钥；不返回任何数据。
  forgetSecureCache() {
    secureCacheInvalidate({ removeKey: true });
    return { ok: true };
  },

  // 仅在最近一次 listAll 与 listTrash 均实时成功且设置未变时，原子写入经过认证的加密快照。
  storeSecureCache() {
    const t0 = Date.now();
    try {
      if (!liveCacheAll || !liveCacheTrash || liveCacheAll.epoch !== settingsEpoch || liveCacheTrash.epoch !== settingsEpoch ||
          liveCacheAll.generation !== secureCacheGeneration || liveCacheTrash.generation !== secureCacheGeneration) {
        return { ok: false, reason: 'not-ready', ms: Date.now() - t0 };
      }
      const r = secureCacheWrite(readSettings());
      if (!r) {
        secureCacheInvalidate({ removeKey: true });
        return { ok: false, reason: 'failed', ms: Date.now() - t0 };
      }
      return { ok: true, savedAt: r.savedAt, bytes: r.bytes, ms: Date.now() - t0 };
    } catch (_) {
      secureCacheInvalidate({ removeKey: true });
      return { ok: false, reason: 'failed', ms: Date.now() - t0 };
    }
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
      const dialog = { title: '选择 Bitwarden CLI 原生可执行文件（' + CLI_LABEL + '）', properties: ['openFile'] };
      if (IS_WIN) dialog.filters = [{ name: 'Windows 可执行文件（bw.exe）', extensions: ['exe'] }];
      const picked = window.utools.showOpenDialog(dialog);
      const p = Array.isArray(picked) ? picked[0] : '';
      if (!p) return { ok: false, canceled: true };
      const verified = await verifyCliBinary(p);
      if (!verified.ok) return verified;
      saveSettingsInternal({ cliPath: verified.path, cliHash: verified.sha256 }, { allowCli: true });
      return { ok: true, path: verified.path, version: verified.version, signer: verified.subject, sha256: verified.sha256, publisherVerified: !!verified.publisherVerified };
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
      fs.writeFileSync(tmpPem, rec.x509.toString(), { encoding: 'utf8', mode: 0o600 });
      if (IS_WIN) {
        fs.writeFileSync(tmpDer, rec.raw, { mode: 0o600 });
        // 仅 Windows 且经用户确认后，使用绝对路径的系统 certutil 导入 DER 应急副本到当前用户 Root。
        await runFile(CERTUTIL, ['-user', '-addstore', '-f', 'Root', tmpDer], { timeout: 20000 });
      }
      // macOS/Linux 到此只保存插件托管 PEM：只影响本插件 CLI 子进程的 NODE_EXTRA_CA_CERTS 与图标请求。
      fs.renameSync(tmpPem, MANAGED_CA_FILE);
      try { fs.chmodSync(MANAGED_CA_FILE, 0o600); } catch (_) {}
      saveSettingsInternal({ caPath: MANAGED_CA_FILE }, { allowCa: true });
      iconMem.clear();
      iconFail.clear();
      return {
        ok: true,
        message: IS_WIN
          ? '已导入当前 Windows 用户（CurrentUser\\Root）的受信任根证书颁发机构。'
          : '已保存到插件托管 CA，仅对本插件的 CLI 与图标请求生效；未修改系统信任库。',
        scope: IS_WIN ? 'CurrentUser\\Root' : 'plugin-managed-pem',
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
      const epoch = settingsEpoch;
      stopServe();
      const token = await unlock(true, epoch);
      assertSettingsCurrent(epoch);
      const port = await ensureServe(false);
      assertSettingsCurrent(epoch);
      const raw = await httpReq(port, 'GET', '/status', token);
      assertSettingsCurrent(epoch);
      const st = unwrap(JSON.parse(raw.body));
      return { ok: true, ms: Date.now() - t0, status: st };
    } catch (e) {
      return { ok: false, ms: Date.now() - t0, message: e.message || String(e) };
    }
  },

  async status() {
    const epoch = settingsEpoch;
    try {
      await unlock(false, epoch);
      const port = await ensureServe(false);
      assertSettingsCurrent(epoch);
      const raw = await httpReq(port, 'GET', '/status', session);
      assertSettingsCurrent(epoch);
      return unwrap(JSON.parse(raw.body));
    } catch (e) {
      if (epoch !== settingsEpoch) assertSettingsCurrent(epoch);
      if (e && e.nonRetryable) throw e;
      return JSON.parse((await cli(['status', '--raw'])) || '{}');
    }
  },

  async listAll() {
    const t0 = Date.now();
    const epoch = settingsEpoch;
    const generation = secureCacheGeneration;
    const token = ++secureAllToken;
    liveCacheAll = null;
    liveCacheTrash = null;
    try {
      const items = unwrap(await api('GET', '/list/object/items')) || [];
      const folders = unwrap(await api('GET', '/list/object/folders')) || [];
      if (epoch === settingsEpoch && generation === secureCacheGeneration && token === secureAllToken && Array.isArray(items) && Array.isArray(folders)) {
        liveCacheAll = { epoch, generation, items, folders };
      }
      return { items, folders, ms: Date.now() - t0 };
    } catch (e) {
      secureCacheInvalidate({ removeKey: true });
      throw e;
    }
  },

  // 回收站只从服务端实时读取，不能混入正常条目列表
  async listTrash() {
    const t0 = Date.now();
    const epoch = settingsEpoch;
    const generation = secureCacheGeneration;
    const token = ++secureTrashToken;
    liveCacheTrash = null;
    try {
      const ret = unwrap(await api('GET', '/list/object/items?trash=true'));
      if (!Array.isArray(ret)) throw new Error('回收站列表格式异常');
      if (epoch === settingsEpoch && generation === secureCacheGeneration && token === secureTrashToken) liveCacheTrash = { epoch, generation, items: ret };
      return { items: ret, ms: Date.now() - t0 };
    } catch (e) {
      secureCacheInvalidate({ removeKey: true });
      throw e;
    }
  },

  async restoreItem(id) {
    if (!id) throw new Error('缺少要恢复的条目 ID');
    secureCacheInvalidate({ removeKey: true });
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
    secureCacheInvalidate({ removeKey: true });
    const ret = unwrap(await api('PUT', '/object/item/' + encodeURIComponent(item.id), body));
    return { ok: true, item: ret };
  },

  async createItem(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('条目数据格式异常');
    secureCacheInvalidate({ removeKey: true });
    const body = cleanJsonValue(obj, 0);
    const ret = unwrap(await api('POST', '/object/item', body));
    return { ok: true, item: ret, id: ret && ret.id };
  },

  async removeItem(id) {
    secureCacheInvalidate({ removeKey: true });
    unwrap(await api('DELETE', '/object/item/' + encodeURIComponent(id)));
    return { ok: true };
  },

  /* ---- 分组（folder）增删改 ---- */
  async createFolder(name) {
    secureCacheInvalidate({ removeKey: true });
    const ret = unwrap(await api('POST', '/object/folder', { name: String(name) }));
    return { ok: true, folder: ret, id: ret && ret.id };
  },

  async renameFolder(id, name) {
    secureCacheInvalidate({ removeKey: true });
    const ret = unwrap(await api('PUT', '/object/folder/' + encodeURIComponent(id), { name: String(name) }));
    return { ok: true, folder: ret };
  },

  async removeFolder(id) {
    secureCacheInvalidate({ removeKey: true });
    unwrap(await api('DELETE', '/object/folder/' + encodeURIComponent(id)));
    return { ok: true };
  },

  async sync() {
    secureCacheInvalidate({ removeKey: true });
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
      outTimer = setTimeout(() => { outTimer = null; lockNow({ keepSecureCache: true }).catch(() => {}); }, OUT_GRACE_MS);
      if (outTimer.unref) outTimer.unref();
    });
  }
  if (window.utools && window.utools.onExit) {
    window.utools.onExit(() => apiSurface.dispose());
  }
} catch (_) {}

// 启动后按配置预热一次（只有配置齐全时才解锁，避免首次打开空转）
