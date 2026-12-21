'use strict';
// 使用临时目录、虚构 CLI 和假系统工具的离线分支测试；不是原生系统、官方签名二进制或真实钥匙环的实机验收。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { realProcess } = require('./server-verification.test.js');
const { createHarness, expectReject } = require('./server-verification.test.js');
const CA_TEXT = fs.readFileSync(path.join(__dirname, 'fixtures', 'offline-test-ca.pem'), 'utf8');
const CA_SHA256 = '72f68d335b1d22503027dc8ac067a00c4aeff0724d6a8e238f5d90e17e27aabb';
const TARGET = 'https://new.vault.example.test/vault';
const FRESH = 'https://latest.vault.example.test/vault';
const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
const plain = (v) => JSON.parse(JSON.stringify(v));
function addTool(h, when, run) {
  const state = h.state;
  if (!state.osTools) {
    state.osTools = [];
    const base = state.cliHandler;
    state.cliHandler = async (c, fallback) => {
      for (const r of state.osTools) if (r.when(c)) return r.run(c, fallback);
      return base ? base(c, fallback) : fallback();
    };
  }
  state.osTools.push({ when, run });
}
const isCodesign = (c) => /[\\/]codesign$/.test(String(c.bin));
const isPs = (c) => String(c.bin) === '/bin/ps';
const isLsof = (c) => String(c.bin) === '/usr/sbin/lsof';
const isPwsh = (c) => /powershell\.exe$/i.test(String(c.bin));
const isCertutil = (c) => /certutil\.exe$/i.test(String(c.bin));
const isTaskkill = (c) => /taskkill\.exe$/i.test(String(c.bin));
const display = (flags = 'runtime', authority = 'Developer ID Application: Bitwarden Inc. (LTZ2PFU5D6)') => ['Identifier=bw', 'Authority=' + authority, 'Authority=Developer ID Certification Authority', 'CodeDirectory v=20500 flags=0x10000(' + flags + ')', 'TeamIdentifier=LTZ2PFU5D6'].join('\n') + '\n';
const macho = () => Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.alloc(28, 0)]);
const elf = () => Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]), Buffer.alloc(24, 0)]);

runAll();
function runAll() {
  test('清单三平台；平台文案与能力一致；未知平台不加密', () => {
    const root = path.resolve(__dirname, '..');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.equal(manifest.version, pkg.version);
    assert.ok(manifest.features.length >= 3);
    for (const feature of manifest.features) assert.deepEqual(feature.platform, ['win32', 'darwin', 'linux']);
    for (const [platform, label, signed] of [['win32', 'Windows', true], ['darwin', 'macOS', true], ['linux', 'Linux', false]]) {
      const h = createHarness({ platform });
      try {
        const s = h.vault.settings();
        assert.equal(s.platform, platform);
        assert.equal(s.platformLabel, label);
        assert.equal(s.cliLabel, platform === 'win32' ? 'bw.exe' : 'bw');
        assert.equal(s.cliPublisherVerified, signed);
        assert.equal(s.caSystemStore, platform === 'win32');
        if (platform === 'linux') {
          assert.match(s.cliPublisher, /无发行者签名校验/);
          assert.doesNotMatch(s.cliVerify, /签名/);
          assert.match(s.credentialProtection, /basic_text/);
        } else if (platform === 'darwin') {
          assert.match(s.cliPublisher, /Developer ID/);
          assert.match(s.credentialProtection, /钥匙串/);
        } else {
          assert.match(s.cliPublisher, /Authenticode/);
          assert.match(s.credentialProtection, /DPAPI/);
        }
        assert.match(s.caTrustLabel, platform === 'win32' ? /当前用户根证书存储/ : /插件托管 PEM/);
      } finally { h.dispose(); }
    }
    const h = createHarness({ platform: 'plan9' });
    try {
      assert.equal(h.private.safeStorageUsable(), false);
      assert.equal(h.private.canEncrypt(), false);
      assert.equal(h.private.seal('fixture-value'), null);
      const s = h.vault.saveSettings({ rememberPassword: true, masterPassword: 'fixture-unsupported-secret' });
      assert.equal(s.rememberPassword, false);
      assert.equal(s.encryptionAvailable, false);
      assert.equal(fs.readFileSync(h.settingsFile, 'utf8').includes('fixture-unsupported-secret'), false);
    } finally { h.dispose(); }
  });
  test('Linux 仅使用真实密钥环；basic_text、unknown、空值或不可用时拒绝持久化', () => {
    for (const backend of ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']) {
      const h = createHarness({ platform: 'linux', storageBackend: backend });
      try {
        assert.equal(h.private.safeStorageUsable(), true);
        assert.equal(h.private.canEncrypt(), true);
        const s = h.vault.settings();
        assert.equal(s.rememberPassword, true);
        assert.equal(s.secretsEncrypted, true);
        assert.equal(h.private.unseal(h.private.seal('fixture-value')), 'fixture-value');
        assert.equal(JSON.stringify(s).includes('fixture-master-value-not-real'), false);
      } finally { h.dispose(); }
    }
    for (const [backend, available] of [['basic_text', true], ['unknown', true], ['', true], [undefined, true], ['gnome_libsecret', false]]) {
      const h = createHarness({ platform: 'linux', storageBackend: backend, storageAvailable: available });
      try {
        assert.equal(h.private.safeStorageUsable(), false);
        assert.equal(h.private.canEncrypt(), false);
        assert.equal(h.private.seal('fixture-value'), null);
        const m = h.vault.saveSettings({ rememberPassword: true, masterPassword: 'new-fixture-secret', apiKey: 'fixture-api-secret' });
        assert.equal(m.rememberPassword, false);
        assert.equal(m.encryptionAvailable, false);
        assert.equal(m.secretsEncrypted, false);
        assert.equal(m.masterPersisted, false);
        assert.equal(m.apiKeyPersisted, false);
        assert.equal(m.secretsEncrypted, false);
        assert.equal(m.credentialSessionOnly, true);
        const disk = fs.readFileSync(h.settingsFile, 'utf8');
        for (const value of ['new-fixture-secret', 'fixture-api-secret', 'fixture-master-value-not-real']) assert.equal(disk.includes(value), false);
        const parsed = JSON.parse(disk);
        assert.equal(parsed.rememberPassword, false);
        assert.equal(parsed.secret, undefined);
        assert.equal(m.hasPassword, true, '仅本次会话可用不等于已写盘');
      } finally { h.dispose(); }
    }
  });
  test('旧 Windows DPAPI 密文迁到 macOS/Linux 后清除，不调用 PowerShell', () => {
    for (const platform of ['darwin', 'linux']) {
      const h = createHarness({ platform, settings: { secret: { master: { enc: 'dpapi', data: 'old-windows-fixture-ciphertext' } } } });
      try {
        assert.equal(h.vault.settings().masterPersisted, false);
        assert.equal(h.vault.settings().rememberPassword, false);
        assert.equal(h.private.canEncrypt(), true);
        assert.equal(fs.readFileSync(h.settingsFile, 'utf8').includes('old-windows-fixture-ciphertext'), false);
        assert.equal(h.state.calls.some(isPwsh), false);
      } finally { h.dispose(); }
    }
  });
  test('Linux 原生 CLI 核验：先绑定 ELF + 版本 + SHA-256，无发行者签名声明', async () => {
    const h = createHarness({ platform: 'linux', exeName: 'bw', fileContent: elf() });
    addTool(h, (c) => c.bin === h.exeReal && c.args[0] === '--version', () => ({ stdout: '2026.11.1\n' }));
    try {
      const r = await h.private.verifyCliBinary(h.exe);
      assert.equal(r.ok, true, r.message);
      assert.equal(r.publisherVerified, false);
      assert.equal(r.path, h.exeReal);
      assert.match(r.sha256, /^[a-f0-9]{64}$/);
      assert.equal(h.state.calls.some(isCodesign), false);
      assert.equal(h.state.calls.some(isPwsh), false);
    } finally { h.dispose(); }
    for (const content of [Buffer.from('#!/bin/sh\necho 2026.11.1\n'), Buffer.from('fixture plain text'), Buffer.alloc(0)]) {
      const bad = createHarness({ platform: 'linux', exeName: 'bw', fileContent: content });
      try {
        const r = await bad.private.verifyCliBinary(bad.exe);
        assert.equal(r.ok, false);
        assert.equal(bad.state.calls.length, 0, '原生格式不符时不应执行版本');
      } finally { bad.dispose(); }
    }
  });
  test('原路径绑定检查：ELF 同长度改写且 mtime 不变，校验拒绝复用旧路径', () => {
    const original = elf();
    const changed = Buffer.from(original); changed[original.length - 1] = 1;
    assert.equal(original.length, changed.length);
    assert.notDeepEqual(original, changed);
    const h = createHarness({ platform: 'linux', exeName: 'bw', fileContent: original });
    try {
      assert.equal(h.vault.detectCli().path, h.exeReal);
      const before = fs.statSync(h.exe);
      fs.writeFileSync(h.exe, changed);
      fs.utimesSync(h.exe, before.atime, before.mtime);
      assert.equal(fs.readFileSync(h.exe).length, fs.readFileSync(h.exeReal).length);
      assert.equal(h.vault.detectCli().path, '', '不能凭同大小同时间戳旧摘要复用');
    } finally { h.dispose(); }
  });
  test('macOS 签名：限定 Bitwarden Developer ID 与 Runtime，verify 成功后才运行版本', async () => {
    const h = createHarness({ platform: 'darwin', exeName: 'bw', fileContent: macho() });
    let displayed = false;
    let versionAfterVerified = false;
    addTool(h, isCodesign, (c) => {
      if (c.args[0] === '--verify') return { stderr: 'fixture signature satisfies requirement' };
      displayed = true;
      return { stderr: display() };
    });
    addTool(h, (c) => c.bin === h.exeReal && c.args[0] === '--version', () => {
      versionAfterVerified = displayed;
      return { stdout: '2026.11.1\n' };
    });
    try {
      const r = await h.private.verifyCliBinary(h.exe);
      assert.equal(r.ok, true, r.message);
      assert.equal(r.publisherVerified, true);
      assert.equal(r.subject, 'Developer ID Application: Bitwarden Inc. (LTZ2PFU5D6)');
      assert.equal(versionAfterVerified, true);
      const tools = h.state.calls.filter(isCodesign);
      assert.equal(tools.length, 2);
      for (const c of tools) assert.equal(c.bin, '/usr/bin/codesign');
      const v = tools.find((c) => c.args[0] === '--verify');
      assert.ok(v.args.includes('--strict'));
      assert.equal(v.args[v.args.length - 1], h.exeReal);
      assert.equal(v.args.includes('--display'), false);
      const req = v.args.find((a) => a.startsWith('--test-requirement='));
      for (const part of ['identifier "bw"', 'anchor apple generic', 'LTZ2PFU5D6', 'field.1.2.840.113635.100.6.2.6', 'field.1.2.840.113635.100.6.1.13', 'Developer ID Application: Bitwarden Inc. (LTZ2PFU5D6)']) assert.ok(req.includes(part), part);
      const d = tools.find((c) => c.args[0] === '--display');
      assert.deepEqual(plain(d.args), ['--display', '--verbose=4', h.exeReal]);
      assert.equal(h.state.calls.some(isPwsh), false);
    } finally { h.dispose(); }
  });
  test('macOS 签名拒签：完整性、发行者、Runtime 或显示失败均不执行版本和绑定', async () => {
    for (const mode of ['verify-reject', 'display-reject', 'wrong-authority', 'no-runtime', 'notaruntime-only', 'no-authority', 'wrong-runtime-token']) {
      const bad = createHarness({ platform: 'darwin', exeName: 'bw', fileContent: macho() });
      let ran = false;
      addTool(bad, isCodesign, (c) => {
        if (c.args[0] === '--verify') return mode === 'verify-reject' ? { error: new Error('fixture codesign rejected signature') } : { stderr: 'fixture valid signature' };
        if (mode === 'display-reject') return { error: new Error('fixture codesign display failed') };
        let text = display();
        if (mode === 'wrong-authority') text = text.replace('Developer ID Application:', 'Developer ID Installer:');
        if (mode === 'no-runtime') text = text.replace('flags=0x10000(runtime)', 'flags=0x10000(none)');
        if (mode === 'notaruntime-only' || mode === 'wrong-runtime-token') text = text.replace('flags=0x10000(runtime)', 'flags=0x10000(notaruntime)');
        if (mode === 'no-authority') text = text.split('\n').filter((x) => !x.startsWith('Authority=')).join('\n');
        return { stderr: text };
      });
      addTool(bad, (c) => c.bin === bad.exeReal && c.args[0] === '--version', () => { ran = true; return { stdout: '2026.11.1' }; });
      try {
        const res = await bad.private.verifyCliBinary(bad.exe);
        assert.equal(res.ok, false, mode);
        assert.equal(ran, false, mode);
      } finally { bad.dispose(); }
    }
    const script = createHarness({ platform: 'darwin', exeName: 'bw', fileContent: Buffer.from('#!/bin/sh\necho 2026.11.1\n') });
    try {
      const res = await script.private.verifyCliBinary(script.exe);
      assert.equal(res.ok, false);
      assert.equal(script.state.calls.length, 0);
    } finally { script.dispose(); }
  });
  test('Windows CLI 保留 Authenticode 发行者与版本校验；其他发行者不执行', async () => {
    const h = createHarness({ platform: 'win32' });
    addTool(h, isPwsh, () => ({ stdout: JSON.stringify({ status: 'Valid', subject: 'CN="Bitwarden, Inc.", O="Bitwarden Inc."' }) }));
    addTool(h, (c) => c.bin === h.exeReal, () => ({ stdout: '2026.11.1\n' }));
    try {
      const r = await h.private.verifyCliBinary(h.exe);
      assert.equal(r.ok, true, r.message);
      assert.equal(r.publisherVerified, true);
      const ps = h.state.calls.find(isPwsh);
      assert.equal(ps.bin, path.join('C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
      assert.equal(ps.env.BW_VERIFY_BIN, h.exeReal);
      assert.ok(ps.args.some((a) => a.includes('Get-AuthenticodeSignature')));
    } finally { h.dispose(); }
    const bad = createHarness({ platform: 'win32' });
    let ran = false;
    addTool(bad, isPwsh, () => ({ stdout: JSON.stringify({ status: 'Valid', subject: 'CN="Other Publisher"' }) }));
    addTool(bad, (c) => c.bin === bad.exeReal, () => { ran = true; return { stdout: '2026.11.1' }; });
    try {
      const r = await bad.private.verifyCliBinary(bad.exe);
      assert.equal(r.ok, false);
      assert.equal(ran, false);
    } finally { bad.dispose(); }
  });
  test('CA 三平台先选后确认，真实公开测试证书；仅 Windows 手工确认导入根证书库', async () => {
    for (const platform of ['win32', 'darwin', 'linux']) {
      const h = createHarness({ platform, settings: { caPath: '' } });
      const external = path.join(h.tmpDir, 'fixture-input-ca.pem');
      fs.writeFileSync(external, CA_TEXT, { encoding: 'utf8', mode: 0o600 });
      h.options.dialogResult = [external];
      try {
        assert.equal((await h.vault.trustCa()).ok, false, '没有选择暂存项时确认必须拒绝');
        const chosen = await h.vault.chooseCa();
        assert.equal(chosen.ok, true, chosen.message);
        assert.equal(chosen.pending, true);
        assert.equal(h.vault.settings().caPath, '', '选择阶段仅暂存，不提前绑定');
        assert.equal(h.state.calls.length, 0, '选择阶段不运行系统信任工具');
        if (platform === 'win32') addTool(h, isCertutil, () => ({}));
        const result = await h.vault.trustCa();
        assert.equal(result.ok, true, result.message);
        assert.equal(result.scope, platform === 'win32' ? 'CurrentUser\\Root' : 'plugin-managed-pem');
        assert.equal(result.cert.fingerprintSha256.replace(/:/g, '').toLowerCase(), CA_SHA256);
        const managed = path.join(h.dataDir, 'trusted-ca.pem');
        assert.equal(h.vault.settings().caPath, managed);
        assert.equal(new crypto.X509Certificate(fs.readFileSync(managed)).ca, true);
        const tools = h.state.calls.filter((c) => isCertutil(c) || isPwsh(c) || isCodesign(c) || isTaskkill(c));
        if (platform === 'win32') {
          assert.equal(tools.length, 1);
          assert.equal(tools[0].bin, path.join('C:/Windows', 'System32', 'certutil.exe'));
          assert.deepEqual(plain(tools[0].args.slice(0, 5)), ['-user', '-addstore', '-f', 'Root', tools[0].args[4]]);
          assert.match(tools[0].args[4], /\.cer$/);
          assert.equal(fs.existsSync(tools[0].args[4]), false, '临时 DER 在导入后清除');
        } else {
          assert.equal(tools.length, 0, 'POSIX 手动确认不得调用系统信任工具或 Windows 工具');
          assert.equal(result.message.includes('未修改系统信任库'), true);
        }
        if (realProcess.platform !== 'win32') assert.equal(fs.statSync(managed).mode & 0o777, 0o600);
        assert.equal((await h.vault.trustCa()).ok, false, '一次选择仅能确认一次');
      } finally { h.dispose(); }
    }
  });
  test('CA 自动识别复制用户原件；Windows 证书存储工具失败不发布托管证书', async () => {
    for (const platform of ['darwin', 'linux']) {
      const h = createHarness({ platform, settings: { cliPath: '', caPath: '' } });
      const certs = path.join(h.dataDir, 'ca');
      fs.mkdirSync(certs, { recursive: true });
      const input = path.join(certs, 'fixture-ca.crt');
      fs.writeFileSync(input, CA_TEXT);
      try {
        const configured = await h.vault.autoConfigure();
        assert.equal(configured.ca.ok, true, configured.ca.message);
        assert.equal(h.vault.settings().caPath, path.join(h.dataDir, 'trusted-ca.pem'));
        assert.equal(h.vault.settings().caInfo.fingerprintSha256.replace(/:/g, '').toLowerCase(), CA_SHA256);
        assert.equal(h.state.calls.some((c) => isCertutil(c) || isPwsh(c) || isCodesign(c)), false);
        assert.equal(fs.existsSync(input), true, '托管复制不删除用户原件');
      } finally { h.dispose(); }
    }
    const h = createHarness({ platform: 'win32', settings: { caPath: '' } });
    const external = path.join(h.tmpDir, 'fixture-input-ca.pem'); fs.writeFileSync(external, CA_TEXT);
    h.options.dialogResult = [external];
    try {
      await h.vault.chooseCa();
      addTool(h, isCertutil, () => ({ error: new Error('fixture certutil denied') }));
      const failed = await h.vault.trustCa();
      assert.equal(failed.ok, false);
      assert.equal(fs.existsSync(path.join(h.dataDir, 'trusted-ca.pem')), false);
      assert.equal(h.vault.settings().caPath, '');
    } finally { h.dispose(); }
  });
  test('POSIX 服务释放：独立进程组的服务被替换时向自身 PID 组发送 SIGKILL', async () => {
    const h = createHarness({ platform: 'linux', exeName: 'bw', fileContent: elf(), cliServer: TARGET });
    h.state.requireSpawned = true;
    try {
      assert.equal((await h.vault.listAll()).items.length, 1);
      const sp = h.state.spawns[0];
      assert.equal(sp.detached, true);
      assert.ok(sp.child.pid > 0);
      h.vault.saveSettings({ serverUrl: FRESH });
      assert.equal(sp.child.killed, true);
      assert.deepEqual(plain(h.state.signals), [{ pid: -sp.child.pid, signal: 'SIGKILL' }]);
      assert.equal(h.private.snapshot().serve, null);
      assert.equal(h.private.snapshot().session, null);
    } finally { h.dispose(); }
  });
  test('Linux /proc 进程归属：仅清理已核实的监听服务；时间戳不符不发信号', async () => {
    const pid = 500001;
    const port = 18089;
    const parseHarness = createHarness({ platform: 'linux', exeName: 'bw', fileContent: elf() });
    try {
      const portHex = port.toString(16).toUpperCase();
      const row = (addr, inode, state = '0A') => ['header', '0: ' + addr + ':' + portHex + ' 00000000:0000 ' + state + ' 00000000:00000000 00000000 10000000 0 0 ' + inode + ' 1 0 100 0 0 10 0'].join('\n');
      assert.deepEqual([...parseHarness.private.parseProcTcpListeners(row('0100007F', '11'), port, false)], ['11']);
      assert.deepEqual([...parseHarness.private.parseProcTcpListeners(row('00000000', '12'), port, false)], ['12']);
      assert.deepEqual([...parseHarness.private.parseProcTcpListeners(row('08080808', '13'), port, false)], [], '非回环监听不属于本地服务');
      assert.deepEqual([...parseHarness.private.parseProcTcpListeners(row('0100007F', '14', '01'), port, false)], [], '只接受 LISTEN 状态');
      const mappedLoopback = [...parseHarness.private.parseProcTcpListeners(row('0000000000000000FFFF00000100007F', '21'), port, true)];
      const mappedOther = [...parseHarness.private.parseProcTcpListeners(row('0000000000000000FFFF000008080808', '22'), port, true)];
      const ipv6Loopback = [...parseHarness.private.parseProcTcpListeners(row('00000000000000000000000001000000', '23'), port, true)];
      assert.deepEqual(mappedLoopback, ['21'], 'IPv4 映射回环地址不管十六进制大小写均应识别');
      assert.deepEqual(mappedOther, []);
      assert.deepEqual(ipv6Loopback, ['23']);
    } finally { parseHarness.dispose(); }
    const h = createHarness({ platform: 'linux', exeName: 'bw', fileContent: elf(), cliServer: TARGET });
    const proc = '/proc/' + pid;
    const statFields = ['S', '1', String(pid), String(pid)].concat(Array(15).fill('0'), ['1000']);
    h.options.fsOverlay = {
      readFileSync: {
        [proc + '/cmdline']: Buffer.from(['bw', 'serve', '--port', String(port), '--hostname', '127.0.0.1', ''].join('\0'), 'utf8'),
        [proc + '/stat']: pid + ' (bw) ' + statFields.join(' ') + ' 0 0\n',
        '/proc/stat': 'btime 1700000000\n',
        '/proc/net/tcp': '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 0100007F:' + port.toString(16).toUpperCase() + ' 00000000:0000 0A 00000000:00000000 00000000 10000000 0 0 12345 1 0 100 0 0 10 0\n',
        '/proc/net/tcp6': '',
      },
      readlinkSync: { [proc + '/exe']: h.exeReal, [proc + '/fd/7']: 'socket:[12345]' },
      dirs: { [proc + '/fd']: ['0', '7'] },
    };
    try {
      const info = await h.private.inspectOwnedProcess(pid, port);
      assert.equal(info.listening, true);
      assert.equal(info.pgrp, pid);
      assert.equal(info.startMs, 1700000010000);
      h.state.netBusy = true;
      await h.private.killStaleServe({ pid, port, exe: h.exeReal, startedAt: 1700000010000 });
      assert.deepEqual(plain(h.state.signals), [{ pid: -pid, signal: 'SIGKILL' }]);
      h.state.signals.length = 0;
      await h.private.killStaleServe({ pid, port, exe: h.exeReal, startedAt: h.now + 60000 });
      assert.deepEqual(plain(h.state.signals), [], '运行记录与进程启动时间不符时不得终止');
      delete h.options.fsOverlay.readFileSync[proc + '/cmdline'];
    } finally { h.dispose(); }
  });
  test('macOS 进程信息解析：独立读取 ps 的 comm/args，并用 lsof 核对回环监听端口', async () => {
    const pid = 500001;
    const port = 18089;
    const executable = '/Applications/Bitwarden CLI.app/Contents/MacOS/bw';
    const h = createHarness({ platform: 'darwin', exeName: 'bw', fileContent: macho() });
    addTool(h, isPs, (c) => c.args.includes('args=')
      ? { stdout: executable + ' serve --port ' + port + ' --hostname 127.0.0.1\n' }
      : { stdout: pid + ' ' + pid + ' 00:15 S ' + executable + '\n' });
    addTool(h, isLsof, () => ({ stdout: 'p' + pid + '\n[listener]\nn127.0.0.1:' + port + '\n' }));
    try {
      const info = await h.private.inspectOwnedProcess(pid, port);
      assert.equal(info.pid, pid);
      assert.equal(info.exe, executable);
      assert.equal(info.pgrp, pid);
      assert.equal(info.listening, true);
      assert.match(info.cmd, /serve --port 18089 --hostname 127\.0\.0\.1/);
      assert.ok(h.now - info.startMs >= 15000 && h.now - info.startMs <= 20000);
    } finally { h.dispose(); }
  });
}

async function main() {
  let passed = 0;
  for (const item of tests) {
    try { await item.fn(); passed += 1; console.log('  ok   ' + item.name); }
    catch (e) { console.log('  FAIL ' + item.name + '\n       ' + String(e && e.stack || e).split('\n').slice(0, 5).join('\n       ')); }
  }
  console.log('\n离线平台分支验证：' + passed + '/' + tests.length + ' 通过');
  if (passed !== tests.length) process.exitCode = 1;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
module.exports = { main };
