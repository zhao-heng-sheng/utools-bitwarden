// 发布前自检：语法、清单、安全边界、资源完整性、个人信息残留
// 用法：node tests/check.js [目标目录，默认当前目录]
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ARGS = process.argv.slice(2);
const REPO_MODE = ARGS.includes('--repo');
const ROOT = path.resolve(ARGS.find((a) => !a.startsWith('--')) || '.');
const problems = [];
const warnings = [];
const ok = (m) => console.log('  ok   ' + m);
const bad = (m) => {
  problems.push(m);
  console.log('  FAIL ' + m);
};
const warn = (m) => {
  warnings.push(m);
  console.log('  warn ' + m);
};

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));

function walk(dir, out) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.name === '.git' || d.name === 'node_modules') continue;
    if (d.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

console.log('检查目录：' + ROOT);

/* 1. 清单 */
let manifest = null;
try {
  manifest = JSON.parse(read('plugin.json'));
} catch (e) {
  bad('plugin.json 无法解析：' + e.message);
}
if (manifest) {
  ['main', 'preload', 'logo', 'pluginName', 'version', 'description'].forEach((k) => {
    if (!manifest[k]) bad('plugin.json 缺少字段 ' + k);
  });
  if (!exists(manifest.main || '')) bad('main 指向的文件不存在：' + manifest.main);
  if (manifest.preload && !exists(manifest.preload)) bad('preload 指向的文件不存在：' + manifest.preload);
  if (manifest.logo && !exists(manifest.logo)) bad('logo 指向的文件不存在：' + manifest.logo);
  if (manifest.version && !/^\d+\.\d+\.\d+$/.test(manifest.version)) bad('version 不是 x.y.z：' + manifest.version);

  const codes = [];
  const collect = (arr) => (arr || []).forEach((f) => f && f.code && codes.push(f.code));
  collect(manifest.features);
  (manifest.tools || []).forEach((t) => t && t.code && codes.push(t.code));
  const dup = codes.filter((c, i) => codes.indexOf(c) !== i);
  if (dup.length) bad('功能指令重复：' + dup.join(', '));
  const strCmds = [];
  (manifest.features || []).forEach((f) => Array.isArray(f.cmds) ? f.cmds.forEach((c) => typeof c === 'string' && strCmds.push(c)) : (f.cmds && Array.isArray(f.cmds.type) && f.cmds.type.forEach((c) => typeof c === 'string' && strCmds.push(c))));
  if (strCmds.length > 5) bad('字符串型功能指令超过 5 个：' + strCmds.length);
}

/* 2. 语法 */
const jsFiles = walk(ROOT, []).filter((p) => p.endsWith('.js'));
jsFiles.forEach((p) => {
  try {
    execFileSync(process.execPath, ['--check', p], { stdio: 'pipe', windowsHide: true });
  } catch (e) {
    bad('语法错误：' + path.relative(ROOT, p) + ' ' + (e.stderr || '').toString().slice(0, 200));
  }
});
if (jsFiles.length) ok(jsFiles.length + ' 个 .js 语法通过');

/* 3. 安全边界 */
const forbidden = [
  [/\beval\s*\(/, 'eval 调用'],
  [/new\s+Function\s*\(/, 'new Function 动态执行'],
  [/<script[^>]+src\s*=\s*["']https?:/i, '页面从外链加载脚本'],
  [/shellOpenExternal\s*\([^)]*\)[\s\S]{0,120}(exec|spawn|execFile)/, '打开外链后执行命令'],
];
const textFiles = walk(ROOT, []).filter((p) => /\.(js|html|json|css)$/i.test(p));
textFiles.forEach((p) => {
  const t = fs.readFileSync(p, 'utf8');
  forbidden.forEach(([re, label]) => {
    if (re.test(t)) bad(path.relative(ROOT, p) + ' 命中禁止项：' + label);
  });
});
if (!problems.length) ok('无动态执行/外链脚本');

const preload = manifest && manifest.preload ? read(manifest.preload) : '';
if (preload) {
  if (/window\.[A-Za-z_$]+\s*=\s*(require|process|globalThis)/.test(preload)) bad('preload 直接暴露 Node 能力到 window');
  if (/require\(['"]\.\/lib\/installer['"]\)/.test(preload)) bad('preload 仍在引用自动安装模块');
  if (/(https?:)?\/\/[^\s'"]*\.(zip|exe|msi)\b/i.test(preload)) bad('preload 里出现可执行文件下载地址');
  if (/taskkill[\s\S]{0,40}\/F/.test(preload)) warn('preload 会强杀进程（回收 bw serve），属于预期行为');
  if (!problems.length) ok('preload 未暴露危险能力');
}

/* 4. 发行包卫生：不得携带二进制/开发文件/个人信息（--repo 时跳过，源码仓库本来就有 demo/tests） */
if (!REPO_MODE) {
const bannedNames = [/^tests?$/i, /^\.github$/i, /^\.vscode$/i, /^\.idea$/i, /^scripts?$/i, /^output$/i];
const bannedExt = /\.(exe|dll|so|dylib|node|msi|7z|zip|map)$/i;
const devFiles = /^(demo|perf|_settings|tmp)/i;
walk(ROOT, []).forEach((p) => {
  const rel = path.relative(ROOT, p);
  const name = path.basename(p);
  if (bannedExt.test(name)) bad('包里混入二进制/压缩包：' + rel);
  if (devFiles.test(name)) bad('包里混入开发文件：' + rel);
  const parts = rel.split(path.sep);
  if (parts.some((s, i) => i < parts.length - 1 && bannedNames.some((re) => re.test(s)))) {
    warn('包里出现开发目录：' + rel);
  }
});

}

const traces = ['zhaohs', '10.126.126', '1787600886', 'workbuddy', '.bitwarden-utools', 'nas-local', 'DX4600', 'console.log@'];
const SELF = path.resolve(__filename);
const SELF_TEXT = fs.readFileSync(SELF, 'utf8');
const scanList = Array.from(new Set(textFiles.concat(jsFiles).map((p) => path.resolve(p))));
scanList.forEach((p) => {
  const t = fs.readFileSync(p, 'utf8');
  if (p === SELF || t === SELF_TEXT) return; /* 扫描器本身要写着特征词清单；仓库里那份副本内容相同，同样跳过 */
  traces.forEach((b) => {
    if (t.includes(b)) bad('残留本机痕迹 ' + b + ' → ' + path.relative(ROOT, p));
  });
});
if (!problems.length) ok('无本机个人信息残留');

/* 5. 图标：不是 uTools 默认图，且是 256x256 */
const DEFAULT_LOGO = 'c4a8ac6e06310f40e2512d44f5eace46376351f769ac689519a8ff486c18fe62';
if (manifest && manifest.logo && exists(manifest.logo)) {
  const crypto = require('node:crypto');
  const buf = fs.readFileSync(path.join(ROOT, manifest.logo));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  if (sha === DEFAULT_LOGO) bad('图标仍是 uTools 默认 logo');
  if (buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG') {
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    if (w !== 256 || h !== 256) warn('logo 尺寸 ' + w + 'x' + h + '，建议 256x256');
    else ok('logo 256x256，sha256 ' + sha.slice(0, 12) + '…');
  } else bad('logo 不是 PNG');
}

/* 6. 结构提示 */
if (!exists('js') && jsFiles.length > 2) warn('脚本没有拆分到 js/ 目录');

console.log('');
if (problems.length) {
  console.log('结论：不通过（' + problems.length + ' 项必须修复）');
  problems.forEach((p) => console.log(' - ' + p));
  process.exit(1);
}
console.log('结论：通过' + (warnings.length ? '（' + warnings.length + ' 项提示）' : ''));
