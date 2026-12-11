// installer.js — 下载并安装 Bitwarden CLI（Go 版单文件 exe，不需要 Node）
// 供 preload.js 调用；也可以单独 require 在命令行里自测。
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');

const HOME = os.homedir();
const DATA_DIR = path.join(HOME, '.utools-vault');
const MANAGED_BIN = path.join(DATA_DIR, 'bin', 'bw.exe');

const MIRRORS = ['', 'https://ghproxy.net/', 'https://gh-proxy.com/', 'https://ghfast.top/'];

let job = null;

function psRun(script, timeoutMs) {
  return new Promise((resolve, reject) => {
    const cp = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true,
    });
    let out = '';
    let err = '';
    const timer = timeoutMs
      ? setTimeout(() => {
          try { cp.kill(); } catch (_) {}
          reject(new Error('命令超时'));
        }, timeoutMs)
      : null;
    cp.stdout.on('data', (d) => (out += d));
    cp.stderr.on('data', (d) => (err += d));
    cp.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolve(out.trim());
      else reject(new Error((err || out || 'exit ' + code).trim()));
    });
  });
}

function getJson(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'utools-vault', Accept: 'application/vnd.github+json' }, timeout: timeoutMs || 20000 },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return getJson(res.headers.location, timeoutMs).then(resolve, reject);
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d) => (body += d));
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
          try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

async function resolveAsset() {
  const rel = await getJson('https://api.github.com/repos/bitwarden/cli/releases/latest');
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const hit = assets.find((a) => /^bw-windows.*\.zip$/i.test(a.name));
  if (!hit) throw new Error('最新版里没有 Windows 安装包');
  return { name: hit.name, url: hit.browser_download_url, version: (rel.tag_name || '').replace(/^v/, '') };
}

function findExe(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const fp = path.join(dir, e.name);
    if (e.isDirectory()) {
      const r = findExe(fp);
      if (r) return r;
    } else if (/^bw\.exe$/i.test(e.name)) return fp;
  }
  return '';
}

// opts: { url, proxy, dir, version }
async function installCli(opts) {
  const o = opts || {};
  const t0 = Date.now();
  const target = o.dir || MANAGED_BIN;
  const tmpDir = path.join(DATA_DIR, 'tmp');
  const zip = path.join(tmpDir, 'bw.zip');
  job = { phase: 'resolve', got: 0, msg: '正在查询最新版本…', ms: 0 };
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    const asset = o.url ? { url: o.url, version: o.version || '' } : await resolveAsset();
    const proxy = (o.proxy || '').trim();

    let lastErr = null;
    for (const m of MIRRORS) {
      const url = m && !o.url ? m + asset.url : asset.url;
      try {
        job = { phase: 'download', got: 0, msg: (m ? '通过镜像下载' : '正在下载') + ' v' + (asset.version || ''), ms: Date.now() - t0 };
        const timer = setInterval(() => {
          try { job.got = fs.statSync(zip).size; } catch (_) {}
        }, 500);
        const cmd =
          "$ProgressPreference='SilentlyContinue';" +
          "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12;" +
          "Invoke-WebRequest -Uri '" + url + "' -OutFile '" + zip + "' -UseBasicParsing" +
          (proxy ? " -Proxy '" + proxy + "'" : '');
        try {
          await psRun(cmd, 15 * 60 * 1000);
        } finally {
          clearInterval(timer);
        }
        if (fs.readFileSync(zip).subarray(0, 2).toString('latin1') !== 'PK') throw new Error('下载内容不是 zip');
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        try { fs.unlinkSync(zip); } catch (_) {}
      }
    }
    if (lastErr) throw lastErr;

    job = { phase: 'extract', got: 0, msg: '正在解压…', ms: Date.now() - t0 };
    const outDir = path.join(tmpDir, 'unpack');
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch (_) {}
    await psRun("Expand-Archive -LiteralPath '" + zip + "' -DestinationPath '" + outDir + "' -Force", 120000);
    const exe = findExe(outDir);
    if (!exe) throw new Error('压缩包里没有 bw.exe');

    job = { phase: 'verify', got: 0, msg: '正在校验…', ms: Date.now() - t0 };
    const run = (args) =>
      new Promise((res, rej) => {
        execFile(exe, args, { windowsHide: true, timeout: 60000 }, (e, so, se) =>
          e ? rej(new Error((se || e.message || '').trim())) : res((so || '').trim())
        );
      });
    const ver = await run(['--version']);
    const serveHelp = await run(['serve', '--help']).then(() => true, () => false);
    if (!serveHelp) throw new Error('这个版本不支持 bw serve，无法使用');

    fs.copyFileSync(exe, target);
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch (_) {}
    try { fs.unlinkSync(zip); } catch (_) {}

    job = { phase: 'done', got: 0, msg: '已安装 bw ' + ver, ms: Date.now() - t0 };
    return { ok: true, path: target, version: ver, ms: Date.now() - t0 };
  } catch (e) {
    job = { phase: 'error', got: 0, msg: e.message || String(e), ms: Date.now() - t0 };
    return { ok: false, message: e.message || String(e), ms: Date.now() - t0 };
  }
}

module.exports = { installCli, installState: () => job, resolveAsset, MANAGED_BIN };

if (require.main === module) {
  const dir = process.argv[2] || '';
  installCli({ dir: dir || undefined, proxy: process.argv[3] || '' }).then((r) => {
    console.log(JSON.stringify(r));
    process.exit(r.ok ? 0 : 1);
  });
}
