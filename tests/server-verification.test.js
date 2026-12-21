'use strict';
// 服务端切换、读回校验与会话边界回归。
// 全程在 VM 沙箱里使用临时配置、虚构凭据、假 CLI / HTTP，不执行真实 bw，不读取真实密码库。
const assert = require('node:assert/strict');
const realRequire = require;
const realProcess = process;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const RealDate = Date;
const { EventEmitter } = require('node:events');

const OLD = 'https://old.vault.example.test';
const TARGET = 'https://new.vault.example.test/vault';
const OTHER = 'https://other.vault.example.test';
const FRESH = 'https://latest.vault.example.test/vault';
const MASTER = 'fixture-master-value-not-real';
const APIKEY = 'fixture-api-key-not-real';
const preloadFile = path.resolve(__dirname, '..', 'preload.js');
const preloadSource = fs.readFileSync(preloadFile, 'utf8');
const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

function classify(args) {
  if (args[0] === 'config' && args[1] === 'server') return args.length === 2 ? 'config-read' : 'config-write';
  if (args[0] === 'unlock') return 'unlock';
  if (args[0] === 'login') return 'login';
  if (args[0] === 'status') return 'cli-status';
  return 'cli-' + String(args[0] || 'unknown');
}

async function expectReject(fn) {
  let caught;
  try { await fn(); } catch (e) { caught = e; }
  assert.ok(caught, '预期操作被拒绝，但实际成功');
  return caught;
}

function createHarness(options) {
  const opt = options || {};
  const blob = (value) => ({ enc: 'safe-storage', data: Buffer.from('fixture-encrypted:' + value, 'utf8').toString('base64') });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-server-fixture-'));
  const dataDir = path.join(tmpDir, '.utools-vault');
  fs.mkdirSync(dataDir, { recursive: true });
  const exe = path.join(tmpDir, opt.exeName || 'bw.exe');
  const fileContent = opt.fileContent === undefined ? 'hash fixture only; never executed' : opt.fileContent;
  fs.writeFileSync(exe, fileContent);
  // 在真实 POSIX 主机上运行离线 VM 回归时，伪造的 CLI 仍须可被执行权限检查；不会被执行。
  if (realProcess.platform !== 'win32') fs.chmodSync(exe, 0o700);
  const exeHash = crypto.createHash('sha256').update(fileContent).digest('hex');
  const exeReal = fs.realpathSync(exe);
  const settingsObj = Object.assign({
    serverUrl: TARGET,
    email: 'fixture@example.test',
    clientId: 'fixture-client-id',
    cliPath: exe,
    cliHash: exeHash,
    rememberPassword: true,
    // 与 VM 内虚构 safeStorage 的加解密格式配套；不是可由真实系统解密的凭据。
    secret: opt.noCredentials ? undefined : {
      master: blob(MASTER),
      ...(opt.apiKey ? { apiKey: blob(APIKEY) } : {}),
    },
    theme: 'system',
  }, opt.settings || {});
  if (!settingsObj.secret) delete settingsObj.secret;
  const settingsFile = path.join(dataDir, 'settings.json');
  const runtimeFile = path.join(dataDir, 'runtime.json');
  fs.writeFileSync(settingsFile, JSON.stringify(settingsObj, null, 2), 'utf8');

  let clock = RealDate.now();
  let timerSeq = 0;
  const timers = new Map();
  class FakeDate extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(clock); }
    static now() { return clock; }
  }
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  const fakeSetTimeout = (fn, ms, ...args) => {
    const delay = Number(ms) || 0;
    const handle = { id: 0, ref() { return handle; }, unref() { return handle; } };
    // 空闲锁定定时器不参与测试计时；短轮询定时器推进虚拟时间，避免真实秒级空等。
    if (delay >= 60000) return handle;
    clock += delay;
    const id = ++timerSeq;
    handle.id = id;
    timers.set(id, () => fn(...args));
    Promise.resolve().then(() => {
      const cb = timers.get(id);
      if (cb) { timers.delete(id); cb(); }
    });
    return handle;
  };
  const fakeClearTimeout = (handle) => { if (handle && handle.id) timers.delete(handle.id); };

  const state = {
    cliServer: opt.cliServer === undefined ? OLD : opt.cliServer,
    loggedIn: opt.loggedIn !== false,
    tokens: [],
    sessionCounter: 0,
    killed: [],
    calls: [],
    spawns: [],
    requests: [],
    cliHandler: null,
    httpHandler: null,
    requireSpawned: false,
    masterEnvSeen: [],
    signals: [],
    dialogs: [],
    master: MASTER, // 新主密码生效时，只允许新核实流程读取它。
  };
  if (opt.runtime) fs.writeFileSync(runtimeFile, JSON.stringify(opt.runtime), 'utf8');

  function runtime() {
    try { return JSON.parse(fs.readFileSync(runtimeFile, 'utf8')); } catch (_) { return {}; }
  }
  function setRuntime(value) { fs.writeFileSync(runtimeFile, JSON.stringify(value), 'utf8'); }

  function defaultCli(call) {
    const a = call.args;
    if (call.kind === 'config-read') return { stdout: state.cliServer + '\r\n' };
    if (call.kind === 'config-write') {
      state.cliServer = String(a[2]);
      return { stdout: 'Saved setting config.\n' };
    }
    if (call.kind === 'unlock') {
      if (!state.loggedIn) return { error: 'You are not logged in.' };
      if (call.env.BW_PASSWORD !== call.expectedMaster) return { error: 'fixture: master password was not supplied through the expected environment' };
      state.masterEnvSeen.push({ kind: 'unlock', value: call.env.BW_PASSWORD });
      state.sessionCounter += 1;
      const token = 'fixture-session-token-' + state.sessionCounter;
      state.tokens.push(token);
      return { stdout: token + '\n' };
    }
    if (call.kind === 'login') {
      if (a[1] === '--apikey') {
        if (call.env.BW_CLIENTID !== 'fixture-client-id' || call.env.BW_CLIENTSECRET !== APIKEY) return { error: 'fixture: API key environment mismatch' };
        state.loggedIn = true;
        return { stdout: 'You are logged in!\n' };
      }
      if (call.env.BW_PASSWORD !== call.expectedMaster) return { error: 'fixture: login password environment mismatch' };
      state.masterEnvSeen.push({ kind: 'login', value: call.env.BW_PASSWORD });
      state.loggedIn = true;
      return { stdout: 'You are logged in!\n' };
    }
    if (call.kind === 'cli-status') {
      return { stdout: JSON.stringify({ serverUrl: state.cliServer, status: state.loggedIn ? 'unlocked' : 'unauthenticated' }) };
    }
    return { error: 'unexpected fixture CLI command: ' + a.join(' ') };
  }

  function execFileStub(bin, args, opts, cb) {
    let call;
    try {
      call = {
        kind: classify(args),
        // 模拟子进程启动时继承的环境：旧调用的密码校验不随稍后的设置保存而改写。
        expectedMaster: state.master,
        bin,
        args: Array.from(args),
        // 模拟 execFile：未传 env 时继承夹具环境；显式传入 env 时只用该环境，不还原插件已删除的凭据。
        env: Object.assign({}, opts && Object.prototype.hasOwnProperty.call(opts, 'env') ? opts.env : fakeEnv),
        options: opts || {},
      };
    } catch (e) {
      // 用普通 Error 交给回调，不把测试夹具的编程错误混进被测逻辑。
      cb(e, '', '');
      return;
    }
    state.calls.push(call);
    Promise.resolve().then(() => {
      const fallback = () => Promise.resolve(defaultCli(call));
      return state.cliHandler ? state.cliHandler(call, fallback) : fallback();
    }).then((res) => {
      const out = res && res.stdout != null ? String(res.stdout) : '';
      if (res && res.error) {
        const err = res.error instanceof Error ? res.error : new Error(String(res.error));
        cb(err, out, res.stderr != null ? String(res.stderr) : String(res.error));
        return;
      }
      cb(null, out, res && res.stderr != null ? String(res.stderr) : '');
    }, (err) => cb(err, '', ''));
  }

  if (!Array.isArray(state.signals)) state.signals = [];
  let pidSeq = 500000;
  function spawnStub(bin, args, opts) {
    const options = opts || {};
    const child = new EventEmitter();
    child.pid = ++pidSeq;
    child.killed = false;
    child.unref = () => {};
    child.kill = () => {
      if (!child.killed) { child.killed = true; state.killed.push(child.pid); }
      return true;
    };
    if (path.resolve(String(bin)).toLowerCase() === path.resolve(exeReal).toLowerCase() && args[0] === 'serve') {
      state.spawns.push({
        bin,
        args: Array.from(args),
        env: Object.assign({}, options.env || {}),
        detached: !!options.detached,
        windowsHide: !!options.windowsHide,
        child,
        at: clock,
      });
    }
    return child;
  }

  function defaultHttp(call) {
    if (state.requireSpawned && !state.spawns.some((s) => !s.child.killed)) return { error: new Error('connect ECONNREFUSED') };
    if (call.path === '/status') return { code: 200, body: JSON.stringify({ success: true, data: { status: 'unlocked', userEmail: 'fixture@example.test' } }) };
    if (call.path.startsWith('/list/object/items')) return { code: 200, body: JSON.stringify({ success: true, data: [{ id: 'fixture-item', name: 'Fixture login' }] }) };
    if (call.path.startsWith('/list/object/folders')) return { code: 200, body: JSON.stringify({ success: true, data: [] }) };
    return { code: 200, body: JSON.stringify({ success: true, data: {} }) };
  }

  function httpRequestStub(options, onResponse) {
    const req = new EventEmitter();
    const chunks = [];
    const opts = options || {};
    req.write = (chunk) => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; };
    req.destroy = (err) => { if (err) Promise.resolve().then(() => req.emit('error', err)); return req; };
    req.end = () => {
      const call = {
        method: opts.method,
        host: opts.host,
        port: opts.port,
        path: opts.path,
        headers: Object.assign({}, opts.headers || {}),
        body: Buffer.concat(chunks).toString('utf8'),
        at: clock,
      };
      state.requests.push(call);
      Promise.resolve().then(() => {
        const fallback = () => Promise.resolve(defaultHttp(call));
        return state.httpHandler ? state.httpHandler(call, fallback) : fallback();
      }).then((result) => {
        if (!result || result.error) throw (result && result.error) || new Error('fixture HTTP returned no response');
        const res = new EventEmitter();
        res.statusCode = result.code == null ? 200 : result.code;
        res.setEncoding = () => {};
        onResponse(res);
        const body = result.body == null ? '' : String(result.body);
        if (body) res.emit('data', body);
        res.emit('end');
      }).catch((err) => req.emit('error', err));
    };
    return req;
  }

  state.netBusy = !!opt.netBusy;
  const fakeNet = {
    connect() {
      const socket = new EventEmitter();
      socket.setTimeout = () => {};
      socket.destroy = () => {};
      Promise.resolve().then(() => state.netBusy ? socket.emit('connect') : socket.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })));
      return socket;
    },
  };
  const safeStorage = {
    isEncryptionAvailable: () => opt.storageAvailable !== false,
    getSelectedStorageBackend: () => Object.prototype.hasOwnProperty.call(opt, 'storageBackend') ? opt.storageBackend : 'gnome_libsecret',
    encryptString: (value) => Buffer.from('fixture-encrypted:' + String(value), 'utf8'),
    decryptString: (buf) => Buffer.from(buf).toString('utf8').replace(/^fixture-encrypted:/, ''),
  };
  const fakeEnv = {
    SystemRoot: 'C:/Windows',
    PATH: path.dirname(realProcess.execPath),
    ProgramFiles: 'C:/Program Files',
    BW_SESSION: 'inherited-must-be-scrubbed',
    BW_PASSWORD: 'inherited-must-be-scrubbed',
    BW_CLIENTID: 'inherited-must-be-scrubbed',
    BW_CLIENTSECRET: 'inherited-must-be-scrubbed',
  };
  const fakeProcess = {
    pid: 430000, platform: opt.platform || 'win32', env: fakeEnv,
    kill(pid, signal) {
      if (opt.signalFailure) { const e = new Error(opt.signalFailure); e.code = opt.signalFailure; throw e; }
      state.signals.push({ pid, signal });
      return true;
    },
  };
  // 只替换被测代码读取 /proc 的入口，其他文件操作仍使用临时夹具目录。
  // 允许测试创建夹具后再指定虚构 /proc 数据，所有读取只改写内存返回值。
  const fsForVm = new Proxy(fs, {
    get(target, prop) {
      if (prop === 'readFileSync' || prop === 'readlinkSync' || prop === 'readdirSync') {
        return (p, ...args) => {
          const overlay = opt.fsOverlay;
          if (prop === 'readdirSync') {
            if (overlay && overlay.dirs && Object.prototype.hasOwnProperty.call(overlay.dirs, p)) return overlay.dirs[p].slice();
          } else if (overlay && overlay[prop] && Object.prototype.hasOwnProperty.call(overlay[prop], p)) return overlay[prop][p];
          return target[prop](p, ...args);
        };
      }
      const value = Reflect.get(target, prop);
      if (typeof value !== 'function') return value;
      const bound = value.bind(target);
      if (typeof value.native === 'function') bound.native = value.native.bind(target);
      return bound;
    },
  });
  const stubs = {
    'node:child_process': { execFile: execFileStub, execFileSync: () => { throw new Error('fixture forbids sync child execution'); }, spawn: spawnStub },
    'node:http': { request: httpRequestStub },
    'node:https': { request: () => { throw new Error('fixture forbids real HTTPS'); } },
    'node:tls': {},
    'node:crypto': crypto,
    'node:net': fakeNet,
    'node:fs': fsForVm,
    'node:path': path,
    'node:os': { homedir: () => tmpDir },
    electron: { safeStorage },
  };
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    Buffer, URL, URLSearchParams, process: fakeProcess, require: (id) => Object.prototype.hasOwnProperty.call(stubs, id) ? stubs[id] : realRequire(id),
    setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, Date: FakeDate,
    window: { utools: {
      showOpenDialog(dialog) {
        state.dialogs.push(JSON.parse(JSON.stringify(dialog)));
        return Array.isArray(opt.dialogResult) ? opt.dialogResult.slice() : [];
      },
    } },
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(preloadSource, context, { filename: 'preload.js', timeout: 10000 });
  const vault = vm.runInContext('window.vault', context, { timeout: 2000 });
  const privateApi = vm.runInContext([
    '({',
    '  unlock, readCliServer, ensureCliServer, spawnServe, verifyCliBinary, inspectOwnedProcess,',
    '  parseProcTcpListeners, killTree, killStaleServe, safeStorageUsable, seal, unseal, canEncrypt, fileSha256Sync,',
    '  snapshot() { return { session, sessionAt, sessionEpoch, settingsEpoch, serve: serve ? {',
    '    port: serve.port, epoch: serve.epoch, token: serve.token, hasChild: !!serve.child,',
    '    childKilled: !!(serve.child && serve.child.killed) } : null }; }',
    '})',
  ].join('\n'), context, { timeout: 2000 });

  function kinds() { return state.calls.map((c) => c.kind); }
  function resetCalls() { state.calls.length = 0; state.spawns.length = 0; state.requests.length = 0; }
  function setCliHandler(fn) { state.cliHandler = fn; }
  function setHttpHandler(fn) { state.httpHandler = fn; }
  function dispose() {
    try { vault.dispose(); } catch (_) {}
    timers.clear();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch (_) {}
  }

  return {
    vault, private: privateApi, state, exe, exeReal, tmpDir, dataDir, settingsFile, runtimeFile, options: opt,
    get now() { return clock; },
    get epoch() { return privateApi.snapshot().settingsEpoch; },
    runtime, setRuntime, kinds, resetCalls, setCliHandler, setHttpHandler, dispose,
  };
}

// 单个可读的检查函数，避免各场景遗漏地址证明字段。
function assertNoProof(h) {
  const rt = h.runtime();
  assert.equal(rt.lastServer, '');
  assert.equal(rt.lastUnlock, 0);
}

function assertOnlyConfigFailed(h, expectedKinds) {
  assert.deepEqual(h.kinds(), expectedKinds);
  assert.equal(h.state.tokens.length, 0);
  assert.equal(h.state.spawns.length, 0);
  assert.equal(h.state.requests.length, 0);
  const snap = h.private.snapshot();
  assert.equal(snap.session, null);
  assert.equal(snap.sessionEpoch, -1);
  assert.equal(snap.serve, null);
  assertNoProof(h);
}


function runAll() {
  test('切换失败：报错后立即停止，无登录、解锁、服务或地址证明', async () => {
    const h = createHarness({ cliServer: OLD, runtime: { lastServer: TARGET, lastUnlock: 9000000 } });
    h.setCliHandler((call, fallback) => {
      if (call.kind === 'config-write') return Promise.resolve({ error: new Error('fixture: network failure') });
      return fallback();
    });
    try {
      const e = await expectReject(() => h.vault.listAll());
      assert.match(e.message, /切换 Bitwarden CLI 服务端失败/);
      assert.match(e.message, /network failure/);
      assert.equal(e.code, 'SERVER_VERIFY_FAILED');
      assert.equal(e.nonRetryable, true);
      assertOnlyConfigFailed(h, ['config-read', 'config-write']);
    } finally { h.dispose(); }
  });

  test('切换命令报告成功但未生效：不信任成功输出，不开始登录或解锁', async () => {
    const h = createHarness({ cliServer: OLD });
    h.setCliHandler((call, fallback) => {
      if (call.kind === 'config-write') return Promise.resolve({ stdout: 'Saved setting config. (fixture reports success only)' });
      return fallback();
    });
    try {
      const e = await expectReject(() => h.private.unlock(true));
      assert.match(e.message, /服务端校验不一致/);
      assert.ok(e.message.includes(TARGET) && e.message.includes(OLD));
      assertOnlyConfigFailed(h, ['config-read', 'config-write', 'config-read']);
    } finally { h.dispose(); }
  });

  for (const variant of [
    { name: '读回失败', mode: 'reject', message: 'fixture: transient config read error', re: /无法核实 Bitwarden CLI 的实际服务端/ },
    { name: '读回空输出', mode: 'empty', message: '', re: /无法核实 Bitwarden CLI 的实际服务端/ },
    { name: '读回多行', mode: 'multi', message: '', re: /无法核实 Bitwarden CLI 的实际服务端/ },
    { name: '读回非 URL', mode: 'malformed', message: '', re: /无法核实 Bitwarden CLI 的实际服务端/ },
  ]) {
    test('切换后' + variant.name + '：判为未确认，不继续登录或解锁', async () => {
      const h = createHarness({ cliServer: OLD });
      let reads = 0;
      h.setCliHandler((call, fallback) => {
        if (call.kind === 'config-read' && ++reads === 2) {
          if (variant.mode === 'reject') return Promise.resolve({ error: new Error(variant.message) });
          if (variant.mode === 'empty') return Promise.resolve({ stdout: ' \r\n' });
          if (variant.mode === 'multi') return Promise.resolve({ stdout: TARGET + '\n' + TARGET + '\n' });
          return Promise.resolve({ stdout: 'not a valid url / undefined' });
        }
        return fallback();
      });
      try {
        const e = await expectReject(() => h.private.unlock(true));
        assert.match(e.message, variant.re);
        if (variant.message) assert.ok(e.message.includes(variant.message));
        assert.equal(e.code, 'SERVER_VERIFY_FAILED');
        assertOnlyConfigFailed(h, ['config-read', 'config-write', 'config-read']);
      } finally { h.dispose(); }
    });
  }

  test('登录前实际地址漂移：停止登录，不发送 Credential 环境变量', async () => {
    for (const mode of ['different', 'empty', 'throw']) {
      const h = createHarness({ cliServer: OLD, loggedIn: false });
      let reads = 0;
      h.setCliHandler((call, fallback) => {
        if (call.kind === 'config-read' && ++reads === 3) {
          if (mode === 'different') { h.state.cliServer = OTHER; return Promise.resolve({ stdout: OTHER }); }
          if (mode === 'throw') return Promise.resolve({ error: new Error('fixture config failure') });
          return Promise.resolve({ stdout: '' });
        }
        return fallback();
      });
      try {
        const e = await expectReject(() => h.private.unlock(true));
        assert.match(e.message, /登录前复核 /);
        assert.match(e.message, /中止登录与解锁/);
        assert.deepEqual(h.kinds(), ['config-read', 'config-write', 'config-read', 'unlock', 'config-read']);
        assert.equal(h.state.tokens.length, 0);
        assert.equal(h.state.calls.some((c) => c.kind === 'login'), false);
        assert.equal(h.state.calls.some((c) => c.kind === 'unlock' && c.env.BW_PASSWORD === MASTER && h.state.calls.filter((x) => x.kind === 'login').length), false);
        const snap = h.private.snapshot();
        assert.equal(snap.session, null); assert.equal(snap.serve, null); assertNoProof(h);
      } finally { h.dispose(); }
    }
  });

  for (const loginMode of ['password', 'apikey']) {
    test('登录（' + loginMode + '）后解锁前地址漂移：拒绝第二次解锁，丢弃旧会话', async () => {
      const h = createHarness({
        cliServer: OLD, loggedIn: false,
        apiKey: loginMode === 'apikey',
      });
      let logins = 0;
      h.setCliHandler((call, fallback) => {
        if (call.kind === 'login' && ++logins === 1) {
          return fallback().then((r) => { h.state.cliServer = OTHER; return r; });
        }
        return fallback();
      });
      try {
        const e = await expectReject(() => h.private.unlock(true));
        assert.match(e.message, /登录后解锁前复核 Bitwarden CLI 实际服务端失败/);
        assert.match(e.message, /中止登录与解锁/);
        const kinds = h.kinds();
        assert.deepEqual(kinds, ['config-read', 'config-write', 'config-read', 'unlock', 'config-read', 'login', 'config-read']);
        assert.equal(kinds.filter((k) => k === 'unlock').length, 1, '只允许首次探测登录状态，第二次解锁必须被拒绝');
        assert.equal(kinds.filter((k) => k === 'login').length, 1);
        const callLogin = h.state.calls.find((c) => c.kind === 'login');
        if (loginMode === 'password') {
          assert.deepEqual(callLogin.args, ['login', 'fixture@example.test', '--passwordenv', 'BW_PASSWORD', '--raw']);
          assert.ok(!callLogin.args.join(' ').includes(MASTER));
          assert.equal(callLogin.env.BW_PASSWORD, MASTER);
        } else {
          assert.deepEqual(callLogin.args, ['login', '--apikey']);
          assert.equal(callLogin.env.BW_CLIENTSECRET, APIKEY);
          assert.equal(callLogin.env.BW_CLIENTID, 'fixture-client-id');
        }
        assert.equal(h.private.snapshot().session, null);
        assert.equal(h.private.snapshot().serve, null);
        assert.equal(h.state.spawns.length, 0);
        assertNoProof(h);
      } finally { h.dispose(); }
    });
  }

  test('解锁完成后地址漂移：丢弃本次会话，绝不写入地址证明', async () => {
    for (const mode of ['different', 'empty', 'throw']) {
      const h = createHarness({ cliServer: OLD });
      let reads = 0;
      h.setCliHandler((call, fallback) => {
        if (call.kind === 'config-read' && ++reads === 3) {
          if (mode === 'different') return Promise.resolve({ stdout: OTHER + '\n' });
          if (mode === 'empty') return Promise.resolve({ stdout: '\uFEFF\r\n' });
          return Promise.resolve({ error: new Error('fixture: config reader exploded') });
        }
        return fallback();
      });
      try {
        const e = await expectReject(() => h.private.unlock(true));
        assert.match(e.message, /解锁后复核 Bitwarden CLI 实际服务端失败/);
        assert.match(e.message, /丢弃本次会话/);
        assert.equal(e.code, 'SERVER_VERIFY_FAILED');
        assert.deepEqual(h.kinds(), ['config-read', 'config-write', 'config-read', 'unlock', 'config-read']);
        assert.equal(h.private.snapshot().session, null);
        assert.equal(h.private.snapshot().sessionEpoch, -1);
        assert.equal(h.private.snapshot().serve, null);
        assert.equal(h.state.spawns.length, 0);
        assertNoProof(h);
      } finally { h.dispose(); }
    }
  });

  test('已核实但解锁失败：保留失败原因，不写地址或时间，不启动服务', async () => {
    const h = createHarness({ cliServer: OLD });
    h.setCliHandler((call, fallback) => {
      if (call.kind === 'unlock') return Promise.resolve({ error: new Error('fixture: invalid master password') });
      return fallback();
    });
    try {
      const e = await expectReject(() => h.private.unlock(true));
      assert.match(e.message, /invalid master password/);
      assert.deepEqual(h.kinds(), ['config-read', 'config-write', 'config-read', 'unlock']);
      assert.equal(h.private.snapshot().session, null);
      assert.equal(h.state.spawns.length, 0);
      assertNoProof(h);
    } finally { h.dispose(); }
  });

  test('CLI 已指向目标：切换前后规范化地址、允许单行换行和末尾斜线，不重复设置', async () => {
    const h = createHarness({ cliServer: TARGET + '/\r\n' });
    try {
      const token = await h.private.unlock(true);
      assert.equal(token, 'fixture-session-token-1');
      assert.deepEqual(h.kinds(), ['config-read', 'unlock', 'config-read']);
      assert.equal(h.state.cliServer, TARGET + '/\r\n', '已经一致时不得写回或改变 CLI 地址');
      const rt = h.runtime();
      assert.equal(rt.lastServer, TARGET);
      // 短轮询会推进虚拟时钟；记录时刻必须等于本次会话成功时刻。
      assert.equal(rt.lastUnlock, h.private.snapshot().sessionAt);
      assert.equal(typeof rt.lastUnlock === 'number' && rt.lastUnlock > 0, true);
      assert.deepEqual(h.private.snapshot().session, token);
      const calls = ['config-read', 'unlock', 'config-read'].length;
      const again = await h.private.unlock(false);
      assert.equal(again, token);
      assert.equal(h.state.calls.length, calls, '有效内存会话同版本下可以直接复用，不重新调用 CLI');
      for (const call of h.state.calls) {
        assert.equal(call.bin, h.exeReal);
        assert.equal(call.env.BW_SESSION, undefined);
        assert.equal(call.env.BW_CLIENTSECRET, undefined);
        // 显式环境不会带回已删除的继承凭据：只有解锁显式提供主密码，其余命令没有此变量。
        assert.equal(call.env.BW_PASSWORD, call.kind === 'unlock' ? MASTER : undefined);
      }
    } finally { h.dispose(); }
  });

  test('设置版本变更后不复用内存旧会话，重新核实目标', async () => {
    const h = createHarness({ cliServer: TARGET });
    try {
      const first = await h.private.unlock(true);
      h.resetCalls();
      h.vault.saveSettings({ serverUrl: FRESH });
      assert.equal(h.private.snapshot().session, null);
      assert.equal(h.private.snapshot().sessionEpoch, -1);
      assertNoProof(h);
      const second = await h.private.unlock(false);
      assert.notEqual(second, first);
      assert.deepEqual(h.kinds(), ['config-read', 'config-write', 'config-read', 'unlock', 'config-read']);
      assert.equal(h.state.cliServer, FRESH);
      assert.equal(h.runtime().lastServer, FRESH);
    } finally { h.dispose(); }
  });

  for (const changed of ['serverUrl', 'masterPassword', 'email']) {
    for (const failure of [null, 'auth-error', 'plain-unlock-error']) {
      const label = '保存设置（' + changed + '）打断旧解锁（' + (failure || '成功即将返回') + '）：旧结果不得开放读写或污染新证明';
      test(label, async () => {
        const target = changed === 'serverUrl' ? FRESH : TARGET;
        const h = createHarness({ cliServer: OLD });
        h.state.requireSpawned = true;
        let pauseFirstUnlock;
        let enteredFirstUnlock;
        const atUnlock = new Promise((resolve) => { enteredFirstUnlock = resolve; });
        let count = 0;
        h.setCliHandler(async (call, fallback) => {
          if (call.kind === 'unlock' && ++count === 1) {
            enteredFirstUnlock();
            await new Promise((resolve) => { pauseFirstUnlock = resolve; });
            if (failure === 'plain-unlock-error') return { error: new Error('fixture: stale unlock error') };
            if (failure === 'auth-error') return { error: new Error('You are not logged in.') };
            return fallback();
          }
          return fallback();
        });
        try {
          const oldCall = h.vault.listAll();
          const settledOld = oldCall.then((v) => ({ value: v }), (e) => ({ error: e }));
          await atUnlock;
          assert.equal(h.state.calls.filter((c) => c.kind === 'unlock').length, 1);
          const patch = { [changed]: changed === 'serverUrl' ? FRESH : changed === 'masterPassword' ? 'fixture-new-master-not-real' : 'fixture-new-email@example.test' };
          h.vault.saveSettings(patch);
          // 新的凭据仅模拟用户已在 CLI 端生效；旧调用此前已获取旧密码，不会重读它。
          if (changed === 'masterPassword') h.state.master = 'fixture-new-master-not-real';
          assert.equal(h.private.snapshot().session, null, '保存设置立即废止旧会话');
          assertNoProof(h);
          const fresh = changed === 'email' ? h.private.unlock(true) : h.vault.listAll();
          const settledFresh = fresh.then((v) => ({ value: v }), (e) => ({ error: e }));
          await new Promise((resolve) => setImmediate(resolve));
          const newUnlockCalls = () => h.state.calls.filter((c) => c.kind === 'unlock').slice(1);
          assert.equal(newUnlockCalls().length, 0, '旧解锁未退出前不得开始新解锁');
          // 旧调用正在等凭据返回（成功、登录失效或普通失败均覆盖）。保存设置后先释放旧调用，
          // 它必须被 epoch 拦截，然后排队的新调用才可独立完成。
          pauseFirstUnlock();
          const stale = await settledOld;
          assert.equal('value' in stale, false, '旧调用不得返回旧库或新库数据');
          assert.equal(stale.error instanceof Error, false, '跨 VM 错误仍应具有 message/code');
          assert.ok(stale.error && typeof stale.error.message === 'string');
          assert.equal(stale.error.code, 'SERVER_VERIFY_FAILED');
          assert.equal(stale.error.nonRetryable, true);
          assert.match(stale.error.message, /连接设置已变更/);
          // 等待测试夹具的真实异步 CLI 钩子收尾，而不是在微任务断言窗口内假定新队列已完成。
          await new Promise((resolve) => setImmediate(resolve));
          const completed = await settledFresh;
          assert.ok(!completed.error, completed.error && completed.error.stack || '新操作应以成功结束');
          assert.equal(newUnlockCalls().length, 1, '只允许新操作再解锁一次');
          if (changed === 'masterPassword') assert.equal(newUnlockCalls()[0].env.BW_PASSWORD, 'fixture-new-master-not-real');
          else assert.equal(newUnlockCalls()[0].env.BW_PASSWORD, MASTER);
          const rt = h.runtime();
          const epochAfterNew = h.private.snapshot().settingsEpoch;
          assert.equal(rt.lastServer, target);
          assert.equal(typeof rt.lastUnlock === 'number' && rt.lastUnlock > 0, true);
          assert.equal(h.private.snapshot().sessionEpoch, epochAfterNew);
          assert.equal(h.private.snapshot().settingsEpoch, epochAfterNew);
          const expectedSession = failure === null ? 'fixture-session-token-2' : 'fixture-session-token-1';
          assert.equal(h.private.snapshot().session, expectedSession, '新设置必须重新解锁；成功 token 被丢弃，新会话 token 保留');
          if (changed === 'email') assert.equal(h.private.snapshot().serve, null);
          else assert.deepEqual(JSON.parse(JSON.stringify(h.private.snapshot().serve)), { port: 18089, epoch: epochAfterNew, token: expectedSession, hasChild: true, childKilled: false }, '列表请求只能使用新会话对应的本地服务');
          assert.deepEqual(h.state.tokens, failure === null ? ['fixture-session-token-1', 'fixture-session-token-2'] : ['fixture-session-token-1'], '被丢弃的旧 token 不得复用，新解锁必须产生独立 token');
          // listAll 的两次列表请求只能来自重新核实的新会话；旧会话从未获得发起请求的机会。
          const listReqs = h.state.requests.filter((r) => r.path.includes('/list/'));
          assert.equal(listReqs.length, changed === 'email' ? 0 : 2);
          assert.equal(listReqs.every((r) => r.headers.Authorization === 'Bearer ' + expectedSession), true);
        } finally { h.dispose(); }
      });
    }
  }

  test('一个旧解锁排队时另一个请求被保存设置打断：排队请求也不能在旧目标上解锁', async () => {
    const h = createHarness({ cliServer: OLD });
    let release;
    let entered;
    const firstEntered = new Promise((resolve) => { entered = resolve; });
    let first = true;
    h.setCliHandler(async (call, fallback) => {
      if (call.kind === 'unlock' && first) {
        first = false;
        entered();
        await new Promise((resolve) => { release = resolve; });
      }
      return fallback();
    });
    try {
      const oldA = h.vault.listAll().then(() => 'ok', (e) => e);
      await firstEntered;
      const oldB = h.vault.status().then((v) => ({ value: v }), (e) => ({ error: e }));
      // 上述第二次 API 调用也要经过异步启动；让出微任务再由用户保存设置。
      await new Promise((resolve) => setImmediate(resolve));
      h.vault.saveSettings({ serverUrl: FRESH });
      release();
      const a = await oldA;
      const b = await oldB;
      assert.ok(a && typeof a.message === 'string', '旧调用必须以错误结束'); assert.match(a.message, /连接设置已变更/);
      assert.ok(b.error && typeof b.error.message === 'string', '排队请求也必须被中止'); assert.match(b.error.message, /连接设置已变更/);
      assert.equal(b.error.code, 'SERVER_VERIFY_FAILED');
      assert.equal('value' in b, false, 'status 不得降级读取 CLI 或返回旧目标状态');
      assert.equal(h.runtime().lastServer, '');
      assert.equal(h.state.spawns.length, 0);
      assert.equal(h.private.snapshot().session, null);
    } finally { h.dispose(); }
  });

  test('连接测试成功：先核实地址，再启动本地服务并读状态', async () => {
    const h = createHarness({ cliServer: OLD });
    h.state.requireSpawned = true;
    try {
      const r = await h.vault.test({ serverUrl: TARGET });
      assert.equal(r.ok, true, r.message);
      assert.equal(r.status.userEmail, 'fixture@example.test');
      assert.equal(h.state.cliServer, TARGET);
      assert.equal(h.runtime().lastServer, TARGET);
      assert.deepEqual(h.kinds(), ['config-read', 'config-write', 'config-read', 'unlock', 'config-read']);
      assert.equal(h.state.spawns.length, 1);
      const sp = h.state.spawns[0];
      assert.deepEqual(sp.args, ['serve', '--port', '18089', '--hostname', '127.0.0.1']);
      assert.equal(sp.detached, true);
      assert.equal(sp.env.BW_SESSION, 'fixture-session-token-1');
      assert.equal(sp.env.BW_PASSWORD, undefined);
      assert.equal(sp.env.BW_CLIENTID, undefined);
      assert.equal(sp.env.BW_CLIENTSECRET, undefined);
      const statusReq = h.state.requests.find((x) => x.path === '/status');
      assert.equal(statusReq.headers.Authorization, 'Bearer fixture-session-token-1');
      assert.equal(h.private.snapshot().serve.epoch, h.private.snapshot().settingsEpoch);
    } finally { h.dispose(); }
  });

  test('连接测试与状态接口：读回核实失败时明确返回失败/抛错，不启动服务、不读取旧库、不降级 CLI', async () => {
    for (const entry of ['test', 'status']) {
      const h = createHarness({ cliServer: OLD });
      h.setCliHandler((call, fallback) => {
        if (call.kind === 'config-read') return Promise.resolve({ stdout: OTHER });
        if (call.kind === 'config-write') return Promise.resolve({ stdout: 'Saved' });
        return fallback();
      });
      try {
        if (entry === 'test') {
          const r = await h.vault.test();
          assert.equal(r.ok, false);
          assert.match(r.message, /服务端校验不一致/);
        } else {
          const e = await expectReject(() => h.vault.status());
          assert.match(e.message, /服务端校验不一致/);
        }
        assert.deepEqual(h.kinds(), ['config-read', 'config-write', 'config-read']);
        assert.equal(h.state.spawns.length, 0);
        assert.equal(h.state.requests.length, 0);
        assert.equal(h.private.snapshot().session, null);
        assertNoProof(h);
      } finally { h.dispose(); }
    }
  });

  test('本地服务在解锁后被外部替换：不信任旧进程或新地址', async () => {
    const h = createHarness({ cliServer: TARGET });
    h.state.requireSpawned = true;
    try {
      const ready = await h.vault.listAll();
      assert.equal(ready.items.length, 1);
      const firstServe = h.private.snapshot().serve;
      assert.equal(firstServe.port, 18089);
      const oldSpawn = h.state.spawns[0];
      // 模拟端口上存在旧服务，而用户更新到另一目标。保存设置必须旧服务失效，后续失败不借用旧 token。
      h.vault.saveSettings({ serverUrl: FRESH });
      assert.equal(oldSpawn.child.killed, true);
      assert.equal(h.private.snapshot().serve, null);
      assert.equal(h.private.snapshot().session, null);
      h.resetCalls();
      h.setCliHandler((call, fallback) => {
        if (call.kind === 'config-write') return Promise.resolve({ error: new Error('fixture: switch failed after prior success') });
        return fallback();
      });
      const e = await expectReject(() => h.vault.listAll());
      assert.match(e.message, /切换 Bitwarden CLI 服务端失败/);
      assert.deepEqual(h.kinds(), ['config-read', 'config-write']);
      assert.equal(h.state.spawns.length, 0);
      // 唯一真实请求仅在切换前成功读库时发生；失败后无任何请求。
      const failedAt = h.state.calls.filter((c) => c.kind === 'config-write')[0];
      assert.equal(failedAt.bin, h.exeReal);
      assertNoProof(h);
    } finally { h.dispose(); }
  });

  test('解锁期间保存设置，等待就绪的旧服务被回收且不开放端口', async () => {
    const h = createHarness({ cliServer: TARGET });
    let entered;
    let release;
    const waiting = new Promise((resolve) => { entered = resolve; });
    h.setHttpHandler(async (call, fallback) => {
      if (call.path === '/status') {
        entered();
        return new Promise((resolve) => { release = () => resolve(fallback()); });
      }
      return fallback();
    });
    try {
      const spawned = h.private.spawnServe([18089, 18090, 18091, 18092], 'fixture-session-token-1', {}, h.epoch);
      await waiting;
      h.vault.saveSettings({ serverUrl: FRESH });
      // 旧 HTTP 探测允许迟到返回；即使成功，也不能发布旧端口或重新登记旧服务。
      release();
      const e = await expectReject(() => spawned);
      assert.match(e.message, /连接设置已变更/);
      assert.equal(e.nonRetryable, true);
      assert.equal(h.private.snapshot().serve, null);
      assert.equal(h.private.snapshot().session, null);
      assert.equal(h.state.spawns[0].child.killed, true, '旧目标的服务必须被回收');
      assert.equal(h.runtime().lastServer, '', '未核实前不得凭旧 runtime 写入新证明');
      assert.equal(h.state.requests.some((r) => r.path !== '/status'), false);
    } finally { h.dispose(); }
  });

  return tests;
}

if (require.main === module) {
(async () => {
  let passed = 0;
  const failures = [];
  for (const item of runAll()) {
    try {
      await Promise.race([item.fn(), new Promise((_, reject) => setTimeout(() => reject(new Error('fixture timeout waiting for scenario')), 1500))]);
      passed += 1;
      console.log('  ok   ' + item.name);
    } catch (e) {
      failures.push({ name: item.name, error: e });
      console.log('  FAIL ' + item.name + '\n       ' + String(e && e.stack || e).split('\n').slice(0, 5).join('\n       '));
    }
  }
  console.log('\n离线服务端验证：' + passed + '/' + (passed + failures.length) + ' 通过');
  if (failures.length) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exitCode = 1; });
}

// 平台分支验证共用同一套离线 VM 夹具，避免重复实现凭据与进程模拟。
module.exports = { createHarness, expectReject, realProcess };