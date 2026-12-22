'use strict';
// 系统保护加密快照：语法/生命周期/认证性回归；本文件使用 VM 与假 safeStorage，不代表原生 OS 密钥链验收。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHarness } = require('./server-verification.test.js');
const TARGET = 'https://new.vault.example.test/vault';
const MASTER = 'fixture-master-value-not-real';
const SEED_ITEMS = [{ id: 'cache-item-1', name: '加密快照合成标题-登录', type: 1, notes: '仅虚构备注-α', login: { username: 'cache-user@example.test', password: 'fixture-cache-password-NOPE-9182', uris: [{ uri: 'https://cache.example.test' }] } }];
const SEED_FOLDERS = [{ id: 'cache-folder-1', name: '合成分组-甲' }];
const SEED_TRASH = [{ id: 'cache-trash-1', name: '回收站合成条目-乙', deletedDate: '2026-12-20T12:00:00.000Z', type: 2, notes: '秘密回收站备注' }];
const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
function cachePath(h, key) { return path.join(h.dataDir, key ? 'vault-cache.key.json' : 'vault-cache.enc.json'); }
function exists(h, key) { return fs.existsSync(cachePath(h, key)); }
function raw(h, key) { return fs.readFileSync(cachePath(h, key), 'utf8'); }
function write(h, key, text) { fs.writeFileSync(cachePath(h, key), text, 'utf8'); }
function setup(options) {
  const h = createHarness(Object.assign({ cliServer: TARGET }, options || {}));
  h.setHttpHandler(async (call, fallback) => {
    if (call.path === '/list/object/items') return { code: 200, body: JSON.stringify({ success: true, data: SEED_ITEMS }) };
    if (call.path === '/list/object/items?trash=true') return { code: 200, body: JSON.stringify({ success: true, data: SEED_TRASH }) };
    if (call.path === '/list/object/folders') return { code: 200, body: JSON.stringify({ success: true, data: SEED_FOLDERS }) };
    if (call.path === '/status') return { code: 200, body: JSON.stringify({ success: true, data: { status: 'unlocked', userEmail: 'fixture@example.test' } }) };
    return fallback();
  });
  return h;
}
async function stage(h) { await h.vault.listAll(); await h.vault.listTrash(); }
async function stored(h) { await stage(h); const r = h.vault.storeSecureCache(); assert.equal(r.ok, true, 'fixture store hould succeed: ' + JSON.stringify(r)); assert.equal(exists(h), true); assert.equal(exists(h, true), true); return r; }
function expectReject(fn) { return assert.rejects(fn); }

test('加密快照仅在实时分页读取完成后写入，磁盘无条目或凭据明文，读取零网络与零 CLI', async () => {
  const h = setup();
  try {
    await h.vault.listAll();
    const early = h.vault.storeSecureCache();
    assert.equal(early.ok, false); assert.equal(early.reason, 'not-ready');
    assert.equal(exists(h), false); assert.equal(exists(h, true), false);
    await h.vault.listTrash();
    const r = h.vault.storeSecureCache(); assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(exists(h), true); assert.equal(exists(h, true), true);
    const disk = raw(h); const keyDisk = raw(h, true);
    for (const secret of ['加密快照合成标题', 'fixture-cache-password-NOPE', '仅虚构备注', MASTER, h.state.tokens[0]]) {
      assert.equal(disk.includes(secret), false, '密文文件泄漏夹具明文');
      assert.equal(keyDisk.includes(secret), false, '封装密钥文件泄漏夹具明文或会话');
    }
    const obj = JSON.parse(disk), keyObj = JSON.parse(keyDisk);
    assert.equal(obj.header.alg, 'aes-256-gcm'); assert.equal(obj.header.v, 1); assert.equal(obj.header.savedAt, r.savedAt);
    assert.deepEqual(Object.keys(obj.header.identity).sort(), ['binding', 'v']); assert.match(obj.header.identity.binding, /^[a-f0-9]{64}$/);
    for (const marker of ['fixture@example.test', 'vault.example.test', 'fixture-cache-password-NOPE']) assert.equal(disk.includes(marker), false, '头或正文泄漏身份元数据');
    assert.equal(keyObj.wrapped.enc, 'safe-storage');
    assert.equal(Buffer.from(obj.data, 'base64').includes(Buffer.from('fixture-cache-password-NOPE')), false);
    h.resetCalls();
    const rd = h.vault.readSecureCache(); assert.equal(rd.ok, true, JSON.stringify(rd));
    assert.equal(rd.savedAt, r.savedAt); const plain = (v) => JSON.parse(JSON.stringify(v)); assert.deepEqual(plain(rd.items), SEED_ITEMS); assert.deepEqual(plain(rd.folders), SEED_FOLDERS); assert.deepEqual(plain(rd.trash), SEED_TRASH);
    assert.equal(h.state.calls.length + h.state.spawns.length + h.state.requests.length, 0, '只读预览不应访问 CLI、HTTP 或启动服务');
  } finally { h.dispose(); }
});
test('未记住口令或系统加密不可用时不生成快照，界面不能靠回退获得明文缓存', async () => {
  const a = setup();
  try { a.vault.saveSettings({ rememberPassword: false, masterPassword: MASTER }); await stage(a); const r = a.vault.storeSecureCache(); assert.equal(r.ok, false); assert.equal(exists(a), false); assert.equal(a.vault.readSecureCache().ok, false); assert.equal(exists(a), false); } finally { a.dispose(); }
  const b = setup({ storageAvailable: false });
  try { b.vault.saveSettings({ masterPassword: MASTER }); await stage(b); const r = b.vault.storeSecureCache(); assert.equal(r.ok, false); assert.equal(exists(b), false); assert.equal(exists(b, true), false); assert.equal(b.vault.readSecureCache().ok, false); } finally { b.dispose(); }
  const c = setup({ platform: 'linux', storageBackend: 'basic_text' });
  try { assert.equal(c.private.canEncrypt(), false); assert.equal(c.vault.settings().encryptionAvailable, false); const r = c.vault.storeSecureCache(); assert.equal(r.ok, false); assert.equal(exists(c), false); assert.equal(exists(c, true), false); assert.equal(c.vault.readSecureCache().ok, false); } finally { c.dispose(); }
});
test('修改记住口令、账号、服务端或凭据密文后旧快照均作废并删除', async () => {
  for (const [label, change] of [
    ['邮箱', (h) => h.vault.saveSettings({ email: 'next@example.test' })],
    ['服务端', (h) => h.vault.saveSettings({ serverUrl: 'https://latest.vault.example.test' })],
    ['记住口令', (h) => h.vault.saveSettings({ rememberPassword: false })],
  ]) {
    const h = setup();
    try { await stored(h); change(h); assert.equal(exists(h), false, label + '：旧密文未删'); assert.equal(exists(h, true), false, label + '：旧密钥未删'); const r = h.vault.readSecureCache(); assert.equal(r.ok, false, label); assert.equal('items' in r, false); } finally { h.dispose(); }
  }
  const h = setup();
  try {
    await stored(h); const p = path.join(h.dataDir, 'settings.json'); const s = JSON.parse(fs.readFileSync(p, 'utf8'));
    s.secret.master.data = Buffer.from('fixture-encrypted:different-master-fixture', 'utf8').toString('base64'); fs.writeFileSync(p, JSON.stringify(s), 'utf8');
    const r = h.vault.readSecureCache(); assert.equal(r.ok, false); assert.equal(r.reason, 'identity'); assert.equal(exists(h), false); assert.equal(exists(h, true), false);
  } finally { h.dispose(); }
});
test('密文、IV、标签、AAD、身份头、封装密钥、格式或大小被篡改时拒绝并清除两文件', async () => {
  const cases = [
    ['密文字节改写', (h) => { const o = JSON.parse(raw(h)); const b = Buffer.from(o.data, 'base64'); b[0] ^= 1; o.data = b.toString('base64'); write(h, false, JSON.stringify(o)); }],
    ['IV 字节改写', (h) => { const o = JSON.parse(raw(h)); const b = Buffer.from(o.iv, 'base64'); b[0] ^= 1; o.iv = b.toString('base64'); write(h, false, JSON.stringify(o)); }],
    ['认证标签改写', (h) => { const o = JSON.parse(raw(h)); const b = Buffer.from(o.tag, 'base64'); b[0] ^= 1; o.tag = b.toString('base64'); write(h, false, JSON.stringify(o)); }],
    ['时间头改写', (h) => { const o = JSON.parse(raw(h)); o.header.savedAt += 1000; write(h, false, JSON.stringify(o)); }],
    ['身份绑定头改写', (h) => { const o = JSON.parse(raw(h)); o.header.identity.binding = 'a'.repeat(64); write(h, false, JSON.stringify(o)); }],
    ['身份绑定头非法', (h) => { const o = JSON.parse(raw(h)); o.header.identity.binding = 'not-a-digest'; write(h, false, JSON.stringify(o)); }],
    ['旧版明文身份头拒绝', (h) => { const o = JSON.parse(raw(h)); o.header.identity = { v: 1, serverUrl: 'https://vault.example.test', email: 'fixture@example.test', cliPath: '/x/bw', cliHash: 'a'.repeat(64), credentialDigest: 'b'.repeat(64) }; write(h, false, JSON.stringify(o)); }],
    ['IV 非规范 Base64', (h) => { const o = JSON.parse(raw(h)); o.iv = o.iv.slice(0, o.iv.length - 1); write(h, false, JSON.stringify(o)); }],
    ['密文 JSON 损坏', (h) => write(h, false, '{not-json')],
    ['封装密钥密文改写', (h) => { const o = JSON.parse(raw(h, true)); o.wrapped.data = Buffer.from('not-a-valid-envelope', 'utf8').toString('base64'); write(h, true, JSON.stringify(o)); }],
    ['封装密钥 JSON 损坏', (h) => write(h, true, '[')],
    ['缺少封装密钥', (h) => fs.rmSync(cachePath(h, true))],
    ['超过上限', (h) => { fs.writeFileSync(cachePath(h), '', 'utf8'); fs.truncateSync(cachePath(h), 128 * 1024 * 1024 + 1); }],
  ];
  for (const [label, mutate] of cases) {
    const h = setup();
    try {
      await stored(h); h.vault.dispose(); assert.equal(exists(h), true, label + ' 退出清理后应保留密文'); assert.equal(exists(h, true), true, label + ' 退出清理后应保留封装密钥'); mutate(h); const r = h.vault.readSecureCache(); assert.equal(r.ok, false, label + ' 应拒绝');
      assert.ok(r.reason === 'invalid' || r.reason === 'identity', label + ' 的拒绝原因：' + JSON.stringify(r));
      assert.equal('items' in r || 'trash' in r, false, label + ' 拒绝时不得泄漏数据');
      assert.equal(exists(h), false, label + ' 后仍留快照'); assert.equal(exists(h, true), false, label + ' 后仍留密钥');
      assert.equal(h.vault.readSecureCache().ok, false, label + ' 再读仍应为失败');
    } finally { h.dispose(); }
  }
});
test('实时读取失败、仅完成一半或任意写操作后立即清除旧快照，不留下写前可恢复副本', async () => {
  const h1 = setup();
  try { await stored(h1); h1.setHttpHandler(async () => ({ error: new Error('fixture-offline-write') })); await expectReject(() => h1.vault.createItem({ name: '新合成条目' })); assert.equal(exists(h1), false); assert.equal(h1.vault.readSecureCache().ok, false); assert.equal(exists(h1, true), false); } finally { h1.dispose(); }
  const h2 = setup();
  try { await stored(h2); h2.setHttpHandler(async (call, fallback) => call.path === '/list/object/folders' ? { error: new Error('fixture-folders-down') } : fallback()); await expectReject(() => h2.vault.listAll()); assert.equal(exists(h2), false); assert.equal(exists(h2, true), false); } finally { h2.dispose(); }
  const h3 = setup();
  try { await stored(h3); h3.setHttpHandler(async () => ({ error: new Error('fixture-trash-down') })); await expectReject(() => h3.vault.listTrash()); assert.equal(exists(h3), false); assert.equal(exists(h3, true), false); } finally { h3.dispose(); }
  const writes = [
    ['createItem', (h) => h.vault.createItem({ name: '新合成条目' })],
    ['saveItem', (h) => h.vault.saveItem({ id: 'fixture-item', name: '修改合成条目' })],
    ['removeItem', (h) => h.vault.removeItem('fixture-item')],
    ['restoreItem', (h) => h.vault.restoreItem('cache-trash-1')],
    ['createFolder', (h) => h.vault.createFolder('新合成分组')],
    ['renameFolder', (h) => h.vault.renameFolder('folder-id', '更名合成分组')],
    ['removeFolder', (h) => h.vault.removeFolder('folder-id')],
    ['sync', (h) => h.vault.sync()],
  ];
  for (const [label, act] of writes) {
    const h = setup();
    try { await stored(h); await act(h); assert.equal(exists(h), false, label + ' 前未删快照'); assert.equal(h.vault.readSecureCache().ok, false); assert.equal(exists(h, true), false, label + ' 清理孤儿密钥失败'); } finally { h.dispose(); }
  }
});
test('每次写入使用新 IV 并复用封装密钥，明确遗忘或锁定会清盘；磁盘旧密文回放只成为带时间的只读预览', async () => {
  const h = setup();
  try {
    await stored(h); const old = raw(h), oldKey = raw(h, true); const first = JSON.parse(old);
    h.setHttpHandler(async (call, fallback) => { if (call.path === '/list/object/items') return { code: 200, body: JSON.stringify({ success: true, data: [{ id: 'updated', name: '更新后的合成条目' }] }) }; return fallback(); });
    await stage(h); const r2 = h.vault.storeSecureCache(); assert.equal(r2.ok, true, JSON.stringify(r2)); assert.ok(r2.savedAt >= first.header.savedAt); const second = JSON.parse(raw(h));
    assert.notEqual(second.iv, first.iv); assert.notEqual(second.data, first.data); assert.equal(raw(h, true), oldKey);
    // 回滚两个自洽旧文件仍可由同一系统用户解封：这是只读预览的正常可撤销性，不当作实时证明。
    write(h, false, old); write(h, true, oldKey); const prev = h.vault.readSecureCache(); assert.equal(prev.ok, true); assert.equal(prev.savedAt, first.header.savedAt); assert.equal(prev.items[0].id, 'cache-item-1');
    h.vault.forgetSecureCache(); assert.equal(exists(h), false); assert.equal(exists(h, true), false); assert.equal(h.vault.readSecureCache().ok, false);
  } finally { h.dispose(); }
  const k = setup();
  try { await stored(k); await k.vault.lockNow(); assert.equal(exists(k), false); assert.equal(exists(k, true), false); assert.equal(k.vault.readSecureCache().ok, false); } finally { k.dispose(); }
});
test('较早的列表响应晚到时不能覆盖新暂存区，也不能把旧条目写入快照', async () => {
  const h = setup();
  try {
    let releaseFirst; const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    let markStarted; const started = new Promise((resolve) => { markStarted = resolve; });
    let itemsCalls = 0;
    h.setHttpHandler(async (call, fallback) => {
      if (call.path === '/list/object/items') {
        itemsCalls += 1;
        if (itemsCalls === 1) {
          markStarted(); await firstGate;
          return { code: 200, body: JSON.stringify({ success: true, data: [{ id: 'old-response', name: '较早的合成旧条目' }] }) };
        }
        if (itemsCalls === 2) return { code: 200, body: JSON.stringify({ success: true, data: [{ id: 'latest-response', name: '最新合成条目' }] }) };
      }
      return fallback();
    });
    const oldRead = h.vault.listAll();
    await started;
    const latest = await h.vault.listAll();
    assert.equal(latest.items[0].id, 'latest-response');
    await h.vault.listTrash();
    assert.equal(h.vault.storeSecureCache().ok, true);
    releaseFirst();
    const old = await oldRead;
    assert.equal(old.items[0].id, 'old-response');
    assert.equal(h.vault.storeSecureCache().ok, true);
    const cached = h.vault.readSecureCache();
    assert.equal(cached.ok, true); assert.equal(cached.items.length, 1); assert.equal(cached.items[0].id, 'latest-response');
  } finally { h.dispose(); }
});
test('在途列表期间锁定或写入会打断代际，迟到响应不能重建已清理的密文或密钥', async () => {
  for (const [label, act] of [
    ['显式锁定', (h) => h.vault.lockNow()],
    ['保存条目', (h) => h.vault.saveItem({ id: 'cache-item-1', name: '修改后的合成条目' })],
  ]) {
    const h = setup();
    try {
      await stored(h);
      let release; const gate = new Promise((resolve) => { release = resolve; });
      let markStarted; const started = new Promise((resolve) => { markStarted = resolve; });
      let delayed = false;
      h.setHttpHandler(async (call, fallback) => {
        if (call.path === '/list/object/items' && !delayed) { delayed = true; markStarted(); await gate; return { code: 200, body: JSON.stringify({ success: true, data: [{ id: 'late-response', name: '操作前发出的迟到旧响应' }] }) }; }
        return fallback();
      });
      const reading = h.vault.listAll();
      await started;
      await act(h);
      assert.equal(exists(h), false, label + ' 应已删除旧密文');
      assert.equal(exists(h, true), false, label + ' 应已删除封装密钥');
      release();
      const late = await reading;
      assert.equal(late.items[0].id, 'late-response');
      assert.equal(h.vault.storeSecureCache().ok, false, label + ' 后迟到结果不能写入');
      assert.equal(exists(h), false, label + ' 后不应重建密文');
      assert.equal(h.vault.readSecureCache().ok, false, label + ' 后不能读回');
      assert.equal(exists(h, true), false, label + ' 后不应留下孤儿密钥');
    } finally { h.dispose(); }
  }
});

(async () => {
  let passed = 0; const failed = [];
  for (const item of tests) {
    try { await item.fn(); passed += 1; console.log('  ok   ' + item.name); }
    catch (e) { failed.push(item.name); console.log('  FAIL ' + item.name + '\n       ' + String(e && e.stack || e).split('\n').slice(0, 7).join('\n       ')); }
  }
  console.log('\n离线加密快照验证（VM 模拟系统保护）：' + passed + '/' + tests.length + ' 通过');
  if (failed.length) process.exitCode = 1;
})();
