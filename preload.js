// preload.js — 密码库数据层（CommonJS，运行在 uTools 的 Node 上下文）
//
// 数据通道：先 `bw unlock` 拿会话，再在 127.0.0.1 起一个 `bw serve`，
// 走它自己的 HTTP 接口读写全量字段（比反复起 CLI 快两个数量级）。
// 配置全部来自本机 ~/.utools-vault/settings.json，由插件里的「设置」页写入；
// 不再依赖任何外部文件或写死的路径。
const { execFile, spawn, execFileSync } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const HOME = os.homedir();
const DATA_DIR = path.join(HOME, '.utools-vault');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const CACHE_FILE = path.join(DATA_DIR, 'cache.json');
const RUNTIME_FILE = path.join(DATA_DIR, 'runtime.json');
const MANAGED_BIN = path.join(DATA_DIR, 'bin', 'bw.exe');

const HOST = '127.0.0.1';
const PORTS = [18089, 18090, 18091, 18092];
const MAX_BUFFER = 256 * 1024 * 1024;

let session = null;
let sessionAt = 0;
let serve = null; // { port, child, token }

/* ---------------- 配置 ---------------- */

const DEFAULTS = {
  serverUrl: '',
  email: '',
  masterPassword: '',
  clientId: '',
  clientSecret: '',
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
  try {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8').replace(/^\uFEFF/, '');
    const obj = JSON.parse(raw);
    return Object.assign({}, DEFAULTS, obj && typeof obj === 'object' ? obj : {});
  } catch (_) {
    return Object.assign({}, DEFAULTS);
  }
}

function writeSettings(next) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const body = JSON.stringify(next, null, 2);
  fs.writeFileSync(SETTINGS_FILE, body, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(SETTINGS_FILE, 0o600); } catch (_) {}
  return next;
}

function saveSettings(patch) {
  const cur = readSettings();
  const next = Object.assign({}, cur, patch || {});
  // 没勾「记住主密码」就把密文类字段清空，只在本次会话内存里用
  if (!next.rememberPassword) {
    next.masterPassword = '';
    next.clientSecret = '';
  }
  writeSettings(next);
  session = null;
  sessionAt = 0;
  if (serve && serve.child) killTree(serve.child);
  serve = null;
  runtimePwd = patch && typeof patch.masterPassword === 'string' ? patch.masterPassword : runtimePwd;
  return next;
}

let runtimePwd = ''; // 未勾选记住时的临时主密码

/* ---------------- CLI 定位 ---------------- */

function exists(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; }
}

function detectCli() {
  const s = readSettings();
  const cands = [];
  if (s.cliPath) cands.push(s.cliPath);
  if (process.env.BW_CLI_PATH) cands.push(process.env.BW_CLI_PATH);
  cands.push(MANAGED_BIN);
  // PATH 里的 bw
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
  ].forEach((p) => cands.push(p));
  const hit = cands.find((p) => exists(p));
  return { path: hit || '', candidates: cands.filter(Boolean) };
}

function cliPath() {
  const p = detectCli().path;
  if (!p) throw new Error('找不到 Bitwarden CLI（bw.exe）。请到「设置」里指定它的位置。');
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
    execFile(
      cliPath(),
      args,
      { env: cliEnv(extraEnv), maxBuffer: MAX_BUFFER, windowsHide: true, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(((stderr || stdout || err.message) + '').trim()));
        resolve(stdout);
      }
    );
  });
}

function masterPassword() {
  const s = readSettings();
  return s.masterPassword || runtimePwd || '';
}

async function unlock(force) {
  if (!force && session && Date.now() - sessionAt < 10 * 3600 * 1000) return session;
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
    if (/not logged in|not logged in/i.test(e.message)) {
      if (s.clientId && s.clientSecret) {
        await cli(['login', '--apikey'], { BW_CLIENTID: s.clientId, BW_CLIENTSECRET: s.clientSecret });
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
  writeRuntime({ token: session, tokenAt: sessionAt, serverUrl: s.serverUrl });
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

// 端口被别的进程监听（多半是上次没退干净的 bw serve，会话密钥还不一样）→ 跳过它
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
      writeRuntime({ port, pid: child.pid, token, tokenAt: sessionAt || Date.now() });
      return port;
    }
    killTree(child);
  }
  return 0;
}

async function ensureServe(force) {
  if (!force && serve && serve.child && !serve.child.killed) return serve.port;

  const rt = readRuntime();
  const s = readSettings();
  const fresh = !!(
    rt.token &&
    rt.tokenAt &&
    Date.now() - rt.tokenAt < 10 * 3600 * 1000 &&
    (!rt.serverUrl || rt.serverUrl === s.serverUrl)
  );

  // 端口按「上次成功的优先」
  const order = [];
  if (rt.port && PORTS.indexOf(rt.port) >= 0) order.push(rt.port);
  PORTS.forEach((x) => {
    if (order.indexOf(x) < 0) order.push(x);
  });

  if (!force && !session && fresh) {
    session = rt.token;
    sessionAt = rt.tokenAt;
  }

  // 1) 会话还新鲜：先找活着的 serve，找到就直接用（最理想，0 次 CLI 调用）
  if (!force && session) {
    for (const port of order) {
      if (await waitReady(port, session, 500)) {
        writeRuntime({ port });
        serve = { port, child: serve ? serve.child : null, token: session };
        return port;
      }
    }
    // 2) 没有活着的 serve，但会话还能用 → 直接拿它起一个，省掉 unlock
    const reused = await spawnServe(order, session, rt);
    if (reused) return reused;
    session = null;
    sessionAt = 0;
  }

  // 3) 兜底：重新解锁
  const token = await unlock(force);
  for (const port of order) {
    if (await waitReady(port, token, 400)) {
      writeRuntime({ port, token, tokenAt: sessionAt });
      serve = { port, child: serve ? serve.child : null, token };
      return port;
    }
  }
  const port = await spawnServe(order, token, rt);
  if (port) return port;
  throw new Error('bw serve 启动失败（端口都被占用）');
}

async function api(method, urlPath, body, retried) {
  const port = await ensureServe(false);
  const token = session || (await unlock());
  let r;
  try {
    r = await httpReq(port, method, urlPath, token, body);
  } catch (e) {
    if (retried) throw e;
    serve = null;
    return api(method, urlPath, body, true);
  }
  if (r.code === 401 || r.code === 403) {
    if (retried) throw new Error('鉴权失败（HTTP ' + r.code + '）');
    serve = null;
    await unlock(true);
    return api(method, urlPath, body, true);
  }
  let parsed = null;
  try { parsed = r.body ? JSON.parse(r.body) : null; } catch (_) {}
  const msg = parsed && parsed.message ? String(parsed.message) : '';
  // 会话过期时 bw serve 仍回 200，只带 success:false + "Vault is locked"
  if (parsed && parsed.success === false && /lock|unauthor|invalid|re-?auth|session/i.test(msg) && !retried) {
    session = null;
    if (serve && serve.child) killTree(serve.child);
    serve = null;
    await unlock(true);
    return api(method, urlPath, body, true);
  }
  if (r.code >= 400) throw new Error(msg || r.body || 'HTTP ' + r.code);
  if (parsed && parsed.success === false) throw new Error(msg || '请求失败');
  return parsed || {};
}

function unwrap(o) {
  // 兼容 {success,data:{object:"list",data:[...]}} 这类多层包装
  let cur = o;
  for (let i = 0; i < 4; i++) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur) || !('data' in cur)) break;
    if ('success' in cur || 'object' in cur || Array.isArray(cur.data)) cur = cur.data;
    else break;
  }
  return cur;
}


/* ---------------- CLI 自动安装 ---------------- */
const installer = require('./lib/installer');

function installCli(opts) {
  const o = opts || {};
  return installer.installCli(o).then((r) => {
    if (r && r.ok && !o.dir) saveSettings({ cliPath: r.path });
    return r;
  });
}

/* ---------------- 对外 API ---------------- */
const apiSurface = {
  settings() {
    const s = readSettings();
    const d = detectCli();
    return {
      serverUrl: s.serverUrl,
      email: s.email,
      clientId: s.clientId,
      rememberPassword: !!s.rememberPassword,
      theme: s.theme || 'system',
      hasPassword: !!s.masterPassword,
      hasApiKey: !!(s.clientId && s.clientSecret),
      cliPath: s.cliPath,
      resolvedCli: d.path,
      cliExists: !!d.path,
      caPath: s.caPath,
      caExists: !!s.caPath && exists(s.caPath),
      dataDir: DATA_DIR,
      configured: !!(s.serverUrl && s.email && (s.masterPassword || runtimePwd)),
    };
  },

  saveSettings(patch) {
    saveSettings(patch || {});
    return apiSurface.settings();
  },

  detectCli() {
    const d = detectCli();
    return { path: d.path, candidates: d.candidates };
  },

  installCli(opts) {
    return installCli(opts);
  },

  installState() {
    return installJob || null;
  },

  // 把自建服务的 CA 装进「当前用户」的根证书区（不需要管理员），
  // Go 版 bw 走系统证书池，NODE_EXTRA_CA_CERTS 对它无效。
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

  async test(override) {
    const t0 = Date.now();
    try {
      if (override && typeof override === 'object') saveSettings(override);
      session = null;
      sessionAt = 0;
      if (serve && serve.child) killTree(serve.child);
      serve = null;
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
    if (serve && serve.child) killTree(serve.child);
    serve = null;
  },
};

window.vault = apiSurface;

// 退到后台不杀 bw serve，下次打开只需渲染即可秒开；只有 uTools 退出才清理
try {
  if (window.utools && window.utools.onPluginOut) {
    window.utools.onPluginOut(() => { /* 保留 bw serve：下次打开直接命中，秒开 */ });
  }
  if (window.utools && window.utools.onExit) {
    window.utools.onExit(() => apiSurface.dispose());
  }
} catch (_) {}
