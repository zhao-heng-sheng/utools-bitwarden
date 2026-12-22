// util.js — 通用小工具
/* ---------- 工具 ---------- */
function getPath(o, p) {
  return p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
}
function setPath(o, p, v) {
  const ks = p.split('.');
  let cur = o;
  for (let i = 0; i < ks.length - 1; i++) {
    if (!cur[ks[i]] || typeof cur[ks[i]] !== 'object') cur[ks[i]] = {};
    cur = cur[ks[i]];
  }
  cur[ks[ks.length - 1]] = v;
}
function folderName(id) {
  const f = state.folders.find((x) => x.id === id);
  return f ? f.name : '';
}
function fmtDate(s) {
  if (!s) return '';
  const d = new Date(s);
  if (isNaN(d)) return s;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function status(text, kind) {
  const s = $('#status');
  s.textContent = text;
  s.className = kind === 'err' ? 'err' : kind === 'ok' ? 'ok' : '';
}
// 快照预览绝不能触发保存、收藏、移动、删除、创建、同步等写操作。
function previewWriteBlocked() {
  if (!state.preview) return false;
  status('当前是系统加密快照的只读预览，尚未联网核实；请等待实时读取完成。', '');
  return true;
}

function copy(text, what) {
  if (!text) return;
  window.utools.copyText(String(text));
  status(`已复制${what || ''}`, 'ok');
}
function deepCopy(o) {
  return JSON.parse(JSON.stringify(o));
}
