/* 密码库 — 前端界面（纯原生，无打包） */
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

const TYPE_NAME = { 1: '登录', 2: '安全笔记', 3: '银行卡', 4: '身份' };
const FIELD_TYPE = { 0: '文本', 1: '隐藏', 2: '布尔' };
// 2026-12-10 实测：全库 104 条里 0 条填了 TOTP，默认不展示这一项。
// 哪天开始用两步验证，把这里改成 true 即可恢复输入框。
const SHOW_TOTP = false;

const state = {
  items: [],
  folders: [],
  typeFilter: 'all',
  folderFilter: 'all',
  kw: '',
  selId: null,
  work: null,
  dirty: false,
  isNew: false,
};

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
function copy(text, what) {
  if (!text) return;
  window.utools.copyText(String(text));
  status(`已复制${what || ''}`, 'ok');
}
function deepCopy(o) {
  return JSON.parse(JSON.stringify(o));
}

/* ---------- 列宽拖拽 ---------- */
const SIZES_KEY = 'vault.sizes.v1';
const DEFAULT_SIZES = { filters: 172, list: 340 };
let sizes = (() => {
  try {
    const o = JSON.parse(localStorage.getItem(SIZES_KEY) || '{}');
    return {
      filters: Math.max(120, Math.min(320, Number(o.filters) || DEFAULT_SIZES.filters)),
      list: Math.max(220, Math.min(640, Number(o.list) || DEFAULT_SIZES.list)),
    };
  } catch (_) {
    return { ...DEFAULT_SIZES };
  }
})();

function applySizes() {
  const f = $('#filters');
  const l = document.querySelector('.listwrap');
  if (f) { f.style.width = sizes.filters + 'px'; f.style.flexBasis = sizes.filters + 'px'; }
  if (l) { l.style.width = sizes.list + 'px'; l.style.flexBasis = sizes.list + 'px'; }
}
function saveSizes() {
  try { localStorage.setItem(SIZES_KEY, JSON.stringify(sizes)); } catch (_) {}
}
function initSplitters() {
  applySizes();
  [
    { id: 'sp1', key: 'filters', min: 120, max: 320 },
    { id: 'sp2', key: 'list', min: 220, max: 640 },
  ].forEach((c) => {
    const sp = document.getElementById(c.id);
    if (!sp) return;
    sp.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { sp.setPointerCapture(e.pointerId); } catch (_) {}
      sp.classList.add('active');
      document.body.classList.add('col-resizing');
      const startX = e.clientX;
      const startW = sizes[c.key];
      const move = (ev) => {
        const w = Math.max(c.min, Math.min(c.max, startW + (ev.clientX - startX)));
        sizes[c.key] = Math.round(w);
        applySizes();
      };
      const up = () => {
        sp.classList.remove('active');
        document.body.classList.remove('col-resizing');
        sp.removeEventListener('pointermove', move);
        sp.removeEventListener('pointerup', up);
        sp.removeEventListener('pointercancel', up);
        saveSizes();
      };
      sp.addEventListener('pointermove', move);
      sp.addEventListener('pointerup', up);
      sp.addEventListener('pointercancel', up);
    });
    sp.addEventListener('dblclick', () => {
      sizes = { ...DEFAULT_SIZES };
      applySizes();
      saveSizes();
    });
  });

  // 窗口变窄时把列表列收回，保证详情区仍有可用宽度
  window.addEventListener('resize', () => {
    const room = window.innerWidth - sizes.filters - 300;
    if (room >= 220 && sizes.list > room) {
      sizes.list = Math.round(room);
      applySizes();
    }
  });
}

/* ---------- 自动同步 ---------- */
async function autoSync(prefix) {
  try {
    await window.vault.sync();
    return prefix ? prefix + ' · 已同步' : '已同步';
  } catch (e) {
    return (prefix ? prefix + ' · ' : '') + '同步失败：' + (e.message || e);
  }
}

/* ---------- 分组顺序（本地记忆） ---------- */
const ORDER_KEY = 'vault.folderOrder.v1';
let folderOrder = (() => {
  try {
    const a = JSON.parse(localStorage.getItem(ORDER_KEY) || '[]');
    return Array.isArray(a) ? a : [];
  } catch (_) {
    return [];
  }
})();
function saveFolderOrder() {
  try { localStorage.setItem(ORDER_KEY, JSON.stringify(folderOrder)); } catch (_) {}
}
function orderedFolders() {
  return state.folders.filter((f) => f && f.id);
}
function applyFolderOrder() {
  const idx = (id) => {
    const i = folderOrder.indexOf(id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  state.folders = state.folders
    .filter(Boolean)
    .sort((a, b) => idx(a.id) - idx(b.id) || String(a.name).localeCompare(String(b.name), 'zh'));
  const live = new Set(state.folders.map((f) => f.id));
  const pruned = folderOrder.filter((id) => live.has(id));
  if (pruned.length !== folderOrder.length) {
    folderOrder = pruned;
    saveFolderOrder();
  }
}
function reorderFolder(moveId, targetId, after) {
  if (!moveId || moveId === targetId) return;
  const ids = orderedFolders().map((f) => f.id).filter((id) => id !== moveId);
  let at = targetId ? ids.indexOf(targetId) : ids.length;
  if (at < 0) at = ids.length;
  if (after) at += 1;
  ids.splice(at, 0, moveId);
  folderOrder = ids;
  saveFolderOrder();
  applyFolderOrder();
  renderFilters();
  status('分组顺序已保存（本机记忆）', 'ok');
}

/* ---------- 条目排序 / 置顶（本机记忆，按当前列表范围分别记） ---------- */
const ITEM_ORDER_KEY = 'vault.itemOrder.v1';
const PIN_KEY = 'vault.itemPins.v1';

function readMap(key) {
  try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (_) { return {}; }
}
function writeMap(key, m) {
  try { localStorage.setItem(key, JSON.stringify(m)); } catch (_) {}
}
// 一个范围 = 当前左侧选中的过滤条件；分组内排序和「全部条目」排序互不影响
function scopeKey() {
  if (state.typeFilter === 'fav') return 'fav';
  if (state.typeFilter === 'type') return 'type:' + state.typeFilterValue;
  if (state.typeFilter === 'folder') return 'folder:' + (state.folderFilter || '');
  return 'all';
}
function itemOrder() {
  const m = readMap(ITEM_ORDER_KEY);
  const k = scopeKey();
  return Array.isArray(m[k]) ? m[k] : [];
}
function saveItemOrder(list) {
  const m = readMap(ITEM_ORDER_KEY);
  m[scopeKey()] = list.slice(0, 5000);
  writeMap(ITEM_ORDER_KEY, m);
}
function pins() {
  const m = readMap(PIN_KEY);
  const k = scopeKey();
  return Array.isArray(m[k]) ? m[k] : [];
}
function isPinned(id) {
  return pins().indexOf(id) >= 0;
}
function setPinned(id, on) {
  const pm = readMap(PIN_KEY);
  const k = scopeKey();
  let arr = Array.isArray(pm[k]) ? pm[k] : [];
  arr = arr.filter((x) => x !== id);
  if (on) arr.unshift(id);
  pm[k] = arr;
  writeMap(PIN_KEY, pm);

  // 置顶同时把它挪到顺序表最前面，取消置顶就放到队尾
  const o = itemOrder().filter((x) => x !== id);
  if (on) o.unshift(id); else o.push(id);
  saveItemOrder(o);
}
// 按本机记忆的顺序重排；没记过的条目保持原来的名称顺序并排在后面
function applyItemOrder(list) {
  const order = itemOrder();
  const pinSet = new Set(pins());
  if (!order.length && !pinSet.size) return list;
  const pos = new Map(order.map((id, i) => [id, i]));
  return list
    .map((it, i) => ({ it, i }))
    .sort((a, b) => {
      const pa = pinSet.has(a.it.id) ? 0 : 1;
      const pb = pinSet.has(b.it.id) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      const ia = pos.has(a.it.id) ? pos.get(a.it.id) : Number.MAX_SAFE_INTEGER;
      const ib = pos.has(b.it.id) ? pos.get(b.it.id) : Number.MAX_SAFE_INTEGER;
      if (ia !== ib) return ia - ib;
      return a.i - b.i;
    })
    .map((x) => x.it);
}
function reorderItem(moveId, targetId, after) {
  if (!moveId || !targetId || moveId === targetId) return false;
  const ids = currentItems().map((i) => i.id).filter((id) => id !== moveId);
  let at = ids.indexOf(targetId);
  if (at < 0) return false;
  if (after) at += 1;
  ids.splice(at, 0, moveId);
  saveItemOrder(ids);
  renderList();
  status('条目顺序已保存（本机记忆）', 'ok');
  return true;
}

function putItemOnTop(id) {
  const ids = currentItems().map((x) => x.id).filter((x) => x !== id);
  ids.unshift(id);
  saveItemOrder(ids);
  renderList();
}

function moveItemBy(id, dir) {
  const list = applyItemOrder(currentItems());
  const at = list.findIndex((x) => x.id === id);
  if (at < 0) return false;
  const to = at + dir;
  if (to < 0 || to >= list.length) return false;
  const ids = list.map((x) => x.id);
  const t = ids[at];
  ids[at] = ids[to];
  ids[to] = t;
  saveItemOrder(ids);
  renderList();
  status(dir < 0 ? '已上移一位' : '已下移一位', 'ok');
  return true;
}

async function toggleFavorite(item) {
  const next = !item.favorite;
  const t0 = Date.now();
  try {
    await window.vault.saveItem(Object.assign({}, item, { favorite: next }));
    const msg = await autoSync(next ? '已收藏' : '已取消收藏');
    await reload(true);
    selectItem(item.id, true);
    status(
      `${next ? '已收藏' : '已取消收藏'}「${item.name || '未命名'}」 ${Date.now() - t0} ms · ${msg}`,
      'ok'
    );
  } catch (e) {
    status('收藏失败：' + (e.message || e), 'err');
  }
}

function clearDropHint() {
  Array.prototype.forEach.call(document.querySelectorAll('.row.drop-before,.row.drop-after'), (n) =>
    n.classList.remove('drop-before', 'drop-after')
  );
}

async function deleteItemById(id) {
  const item = state.items.find((x) => x.id === id);
  if (!item) return;
  const ok = await dialogBox(`删除「${item.name || '未命名'}」？`, {
    tip: '删除后会同步到服务端，回收站里还能找回',
    okLabel: '删除',
    danger: true,
  });
  if (!ok) return;
  try {
    status('正在删除…');
    const t0 = Date.now();
    await window.vault.removeItem(id);
    const msg = await autoSync(`已删除 ${Date.now() - t0} ms`);
    // 清掉本机顺序表 / 置顶表里对它的引用，避免下次排序残留
    saveItemOrder(itemOrder().filter((x) => x !== id));
    const pm = readMap(PIN_KEY);
    const pk = scopeKey();
    if (Array.isArray(pm[pk])) {
      pm[pk] = pm[pk].filter((x) => x !== id);
      writeMap(PIN_KEY, pm);
    }
    if (state.selId === id) clearDetail();
    await reload();
    status(msg, 'ok');
  } catch (e) {
    status('删除失败：' + (e.message || e), 'err');
  }
}

/* ---------- 通用弹窗（Electron 没有 window.prompt / confirm） ---------- */
function dialogBox(title, opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    const mask = el('div', 'mask');
    const dlg = el('div', 'dialog');
    dlg.appendChild(el('h4', null, title));
    let input = null;
    if (o.input != null) {
      input = el('input', 'grow');
      input.value = o.input;
      input.placeholder = o.placeholder || '';
      dlg.appendChild(input);
    }
    if (o.tip) dlg.appendChild(el('div', 'tip', o.tip));
    const row = el('div', 'dlgrow');
    const cancel = el('button', 'btn', '取消');
    const ok = el('button', 'btn' + (o.danger ? ' danger' : ' primary'), o.okLabel || '确定');
    row.appendChild(cancel);
    row.appendChild(ok);
    dlg.appendChild(row);
    mask.appendChild(dlg);
    document.body.appendChild(mask);

    const close = (v) => { mask.remove(); resolve(v); };
    cancel.onclick = () => close(null);
    ok.onclick = () => close(input ? input.value.trim() : true);
    mask.onclick = (e) => { if (e.target === mask) close(null); };
    mask.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close(null);
      if (e.key === 'Enter') ok.click();
    });
    setTimeout(() => { if (input) { input.focus(); input.select(); } else ok.focus(); }, 0);
  });
}

/* ---------- 分组右键菜单 ---------- */
function closeCtx() {
  const m = document.getElementById('ctxMenu');
  if (m) m.remove();
}
function showCtx(x, y, items) {
  closeCtx();
  const m = el('div', 'ctxmenu');
  m.id = 'ctxMenu';
  items.forEach((it) => {
    const b = el('div', 'ctxitem' + (it.danger ? ' danger' : '') + (it.disabled ? ' disabled' : ''), it.label);
    b.onclick = () => { closeCtx(); if (!it.disabled) it.run(); };
    m.appendChild(b);
  });
  document.body.appendChild(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
  const off = (ev) => {
    if (!m.contains(ev.target)) {
      closeCtx();
      document.removeEventListener('mousedown', off);
    }
  };
  setTimeout(() => document.addEventListener('mousedown', off), 0);
}

async function newFolder() {
  const name = await dialogBox('新建分组', { input: '', placeholder: '分组名', okLabel: '创建' });
  if (!name) return;
  try {
    status('正在创建分组…');
    const created = await window.vault.createFolder(name);
    const msg = await autoSync(`已创建「${name}」`);
    await reload();
    // 新建的分组排到最顶上
    const nid = created && created.id;
    if (nid) {
      folderOrder = [nid].concat(folderOrder.filter((id) => id !== nid));
      saveFolderOrder();
      applyFolderOrder();
      renderFilters();
    }
    status(msg, 'ok');
  } catch (e) {
    status('创建分组失败：' + (e.message || e), 'err');
  }
}

async function renameFolder(id) {
  const f = state.folders.find((x) => x.id === id);
  if (!f) return;
  const name = await dialogBox('重命名分组', { input: f.name, okLabel: '保存' });
  if (!name || name === f.name) return;
  try {
    status('正在重命名…');
    await window.vault.renameFolder(id, name);
    const msg = await autoSync(`已重命名为「${name}」`);
    await reload();
    status(msg, 'ok');
  } catch (e) {
    status('重命名失败：' + (e.message || e), 'err');
  }
}

async function deleteFolder(id) {
  const f = state.folders.find((x) => x.id === id);
  if (!f) return;
  const n = state.items.filter((i) => i.folderId === id).length;
  const ok = await dialogBox(`删除分组「${f.name}」？`, {
    tip: n ? `组内 ${n} 条不会删除，会变成未分组` : '空分组，直接删除',
    okLabel: '删除',
    danger: true,
  });
  if (!ok) return;
  try {
    status('正在删除分组…');
    await window.vault.removeFolder(id);
    const msg = await autoSync(`已删除分组「${f.name}」`);
    await reload();
    status(msg, 'ok');
  } catch (e) {
    status('删除失败：' + (e.message || e), 'err');
  }
}

/* ---------- 拖动归类 ---------- */
async function moveItemToFolder(id, folderId) {
  const item = state.items.find((x) => x.id === id);
  if (!item) return;
  const cur = item.folderId || '';
  const next = folderId || '';
  if (cur === next) return;
  const name = folderName(next) || '未分组';
  status(`正在移动到「${name}」…`);
  const t0 = Date.now();
  try {
    item.folderId = next || null;
    await window.vault.saveItem(item);
    const msg = await autoSync(`已移到「${name}」 ${Date.now() - t0} ms`);
    await reload();
    if (state.selId === id) selectItem(id, true);
    status(msg, 'ok');
  } catch (e) {
    status('移动失败：' + (e.message || e), 'err');
    await reload();
  }
}

/* ---------- 主题 ---------- */
const THEME_MEDIA = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
function resolveTheme(pref) {
  if (pref === 'light' || pref === 'dark') return pref;
  return THEME_MEDIA && THEME_MEDIA.matches ? 'dark' : 'light';
}
function applyTheme(pref) {
  const forced = /[?&]theme=(light|dark)/.exec(location.search);
  const mode = forced ? forced[1] : resolveTheme(pref || (window.vault.settings().theme || 'system'));
  document.documentElement.dataset.theme = mode;
  return mode;
}
if (THEME_MEDIA && THEME_MEDIA.addEventListener) {
  THEME_MEDIA.addEventListener('change', () => {
    const pref = (window.vault.settings().theme || 'system');
    if (pref === 'system') applyTheme('system');
  });
}

/* ---------- 设置 / 首次运行向导 ---------- */
function openSettings(firstRun) {
  const s = window.vault.settings();
  const mask = el('div', 'mask');
  const dlg = el('div', 'dialog cfg');
  dlg.appendChild(el('h4', null, firstRun ? '连接你的密码库' : '设置'));

  const field = (label, node, tip) => {
    const r = el('div', 'cfgrow');
    r.appendChild(el('label', null, label));
    r.appendChild(node);
    if (tip) r.appendChild(el('div', 'cfgtip', tip));
    dlg.appendChild(r);
    return node;
  };
  const inp = (ph, val, type) => {
    const i = el('input', 'grow');
    i.type = type || 'text';
    i.placeholder = ph || '';
    i.value = val == null ? '' : val;
    return i;
  };

  const needCli = !s.cliExists;

  const runInstall = async (btn, note) => {
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '安装中…';
    note.textContent = '正在准备…';
    const timer = setInterval(() => {
      const st = window.vault.installState && window.vault.installState();
      if (!st) return;
      const mb = st.got ? (st.got / 1048576).toFixed(1) + ' MB' : '';
      note.textContent = (st.msg || st.phase) + (mb ? ' · ' + mb : '');
    }, 600);
    const r = await window.vault.installCli({ proxy: '' });
    clearInterval(timer);
    btn.disabled = false;
    btn.textContent = label;
    if (r && r.ok) {
      note.textContent = '已安装 bw ' + (r.version || '') + ' · ' + Math.round((r.ms || 0) / 1000) + 's，继续往下填即可';
      try {
        cliI.value = r.path;
        const tip = cliField.querySelector('.cfgtip');
        if (tip) tip.textContent = '已找到：' + r.path;
      } catch (_) {}
    } else {
      note.textContent = '安装失败：' + ((r && r.message) || '未知错误');
    }
    return r;
  };

  if (needCli) {
    const card = el('div', 'cfgstep');
    card.appendChild(el('div', 'cfgstep-t', '第一步：安装 Bitwarden CLI'));
    card.appendChild(
      el('div', 'cfgtip', '检测不到 bw.exe。点下面按钮自动下载官方版本（约 21 MB 单文件，不依赖 Node），装好再填服务器信息。')
    );
    const stepNote = el('div', 'cfgtip');
    const stepBtn = el('button', 'btn primary', '自动下载并安装');
    card.appendChild(stepBtn);
    card.appendChild(stepNote);
    dlg.appendChild(card);
    stepBtn.onclick = async () => {
      const r = await runInstall(stepBtn, stepNote);
      if (r && r.ok) {
        stepBtn.textContent = '已安装';
        stepBtn.disabled = true;
        card.classList.add('done');
      }
    };
  }

  const urlI = field('服务端地址', inp('https://vault.example.com', s.serverUrl), 'Vaultwarden / Bitwarden 服务器地址，末尾不要带 /');
  const emailI = field('邮箱', inp('you@example.com', s.email), '登录这个密码库用的邮箱');
  const pwdI = field(
    '主密码',
    inp(s.hasPassword ? '已保存，留空表示不修改' : '只在本机使用', '', 'password'),
    '主密码不会上传，只用于调用 bw unlock'
  );

  const rememberI = el('input');
  rememberI.type = 'checkbox';
  rememberI.checked = !!s.rememberPassword;
  const remRow = el('div', 'cfgrow inline');
  remRow.appendChild(rememberI);
  remRow.appendChild(el('span', null, '在本机记住主密码（明文写入 ~/.utools-vault/settings.json，权限 600）'));
  dlg.appendChild(remRow);

  const themeSel = el('select', 'grow');
  [['system', '跟随系统'], ['light', '浅色（亮）'], ['dark', '深色（暗）']].forEach(([v, t]) => {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = t;
    if ((s.theme || 'system') === v) o.selected = true;
    themeSel.appendChild(o);
  });
  themeSel.onchange = () => applyTheme(themeSel.value);
  const themeField = field('主题', themeSel, '默认跟随系统外观，也可以强制浅色或深色');
  themeField.style.minWidth = '160px';

  const cliWrap = el('div', 'cfgfle');
  const cliI = inp('留空自动探测', s.cliPath);
  const probe = el('button', 'btn', '自动探测');
  cliWrap.appendChild(cliI);
  cliWrap.appendChild(probe);
  const cliField = field('bw.exe 路径', cliWrap, s.cliExists ? '已找到：' + s.resolvedCli : '未找到 Bitwarden CLI，请先安装，或在这里填完整路径');
  const envRow = el('div', 'cfgrow');
  envRow.appendChild(el('label', null, '运行环境'));
  const envBox = el('div', 'cfgfle');
  const envText = el('div', 'cfgtip', s.cliExists ? '已检测到 bw CLI：' + s.resolvedCli : '未检测到 BW CLI，点右侧按钮自动下载安装');
  const dlBtn = el('button', 'btn', s.cliExists ? '重新安装' : '自动下载');
  envBox.appendChild(envText);
  envBox.appendChild(dlBtn);
  envRow.appendChild(envBox);
  dlg.appendChild(envRow);

  dlBtn.onclick = () => runInstall(dlBtn, envText);

  probe.onclick = () => {
    const d = window.vault.detectCli();
    if (d.path) cliI.value = d.path;
    cliField.querySelector('.cfgtip').textContent = d.path ? '已找到：' + d.path : '常见位置都没有 bw.exe';
  };

  const caI = field('CA 证书（可选）', inp('自建服务 + 自签证书时填写', s.caPath), '填 .pem / .crt 全路径，作为 NODE_EXTRA_CA_CERTS 使用');

  const caBtn = el('button', 'btn', '信任此证书');
  caI.parentNode.appendChild(caBtn);
  caBtn.onclick = async () => {
    caBtn.disabled = true;
    caBtn.textContent = '导入中…';
    const r = await window.vault.trustCa();
    caBtn.disabled = false;
    caBtn.textContent = '信任此证书';
    const tip = caI.parentNode.querySelector('.cfgtip');
    if (tip) tip.textContent = r.ok ? '已导入当前用户根证书，Go 版 bw 可直接连自建服务' : '导入失败：' + r.message;
  };

  const msg = el('div', 'cfgmsg');
  dlg.appendChild(msg);

  const row = el('div', 'dlgrow');
  const cancel = el('button', 'btn', firstRun ? '稍后再说' : '取消');
  const ok = el('button', 'btn primary', '保存并测试');
  row.appendChild(cancel);
  row.appendChild(ok);
  dlg.appendChild(row);
  mask.appendChild(dlg);
  document.body.appendChild(mask);

  const close = () => mask.remove();
  cancel.onclick = close;
  mask.onclick = (e) => { if (e.target === mask && !firstRun) close(); };
  mask.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !firstRun) close(); });

  ok.onclick = async () => {
    const patch = {
      serverUrl: urlI.value.trim().replace(/\/+$/, ''),
      email: emailI.value.trim(),
      rememberPassword: !!rememberI.checked,
    theme: themeSel.value || 'system',
      cliPath: cliI.value.trim(),
      caPath: caI.value.trim(),
    };
    if (pwdI.value) {
      patch.masterPassword = pwdI.value;
      patch.clientSecret = '';
    }
    if (!patch.serverUrl || !patch.email) {
      msg.className = 'cfgmsg err';
      msg.textContent = '服务端地址和邮箱都要填。';
      return;
    }
    if (!s.hasPassword && !pwdI.value) {
      msg.className = 'cfgmsg err';
      msg.textContent = '请填写主密码。';
      return;
    }
    ok.disabled = true;
    msg.className = 'cfgmsg';
    msg.textContent = '正在测试连接…';
    window.vault.saveSettings(patch);
    const r = await window.vault.test();
    ok.disabled = false;
    if (r.ok) {
      msg.className = 'cfgmsg ok';
      msg.textContent = `连接成功（${r.ms} ms）` + (r.status && r.status.userEmail ? '，账号 ' + r.status.userEmail : '');
      setTimeout(async () => { close(); await reload(true); focusSearch(); }, 600);
    } else {
      msg.className = 'cfgmsg err';
      msg.textContent = '连接失败：' + (r.message || '未知错误');
    }
  };
  setTimeout(() => urlI.focus(), 0);
}

/* ---------- 加载 ---------- */
function focusSearch() {
  const q = $('#q');
  if (!q) return;
  requestAnimationFrame(() => { try { q.focus(); q.select(); } catch (_) {} });
}

function agoText(ts) {
  if (!ts) return '未知时间';
  const d = Math.max(0, Date.now() - ts);
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  return Math.floor(d / 86400000) + ' 天前';
}

function paintFromCache() {
  try {
    const c = window.vault.cached && window.vault.cached();
    if (!c || !c.items || !c.items.length) return false;
    state.items = c.items.filter((i) => !i.deletedDate);
    invalidateBase();
    state.folders = c.folders || [];
    applyFolderOrder();
    renderFilters();
    renderList();
    status(`已从本地缓存载入 ${state.items.length} 条（${agoText(c.savedAt)}），正在刷新…`);
    return true;
  } catch (_) {
    return false;
  }
}

async function boot() {
  applyTheme();
  initSplitters();
  focusSearch();
  const s = window.vault.settings();
  if (!s.cliExists) {
    status('先装 Bitwarden CLI，设置里可以一键下载', 'err');
    openSettings(true);
    return;
  }
  if (!s.configured) {
    status('先完成连接设置', '');
    openSettings(true);
    return;
  }
  paintFromCache();
  await reload(true);
}

async function reload(initial) {
  if (!initial || !state.items.length) status('正在解锁并读取…');
  const t0 = Date.now();
  try {
    const data = await window.vault.listAll();
    state.items = (data.items || []).filter((i) => !i.deletedDate);
    invalidateBase();
    state.folders = data.folders || [];
    applyFolderOrder();
    status(`已载入 ${state.items.length} 条 · ${state.folders.length} 个分组 · ${Date.now() - t0} ms`, 'ok');
    if (initial) {
      const st = await window.vault.status();
      if (st && st.lastSync) status(`已载入 ${state.items.length} 条（上次同步 ${fmtDate(st.lastSync)}）`, 'ok');
    }
    renderFilters();
    renderList();
    if (state.selId) {
      const still = state.items.find((x) => x.id === state.selId);
      if (still) selectItem(state.selId, true);
      else clearDetail();
    }
  } catch (e) {
    status('读取失败：' + (e.message || e), 'err');
  }
}

/* ---------- 左侧过滤 ---------- */
function itemsByType(t) {
  return state.items.filter((i) => i.type === t);
}
function renderFilters() {
  const box = $('#filters');
  box.innerHTML = '';

  const all = el('div', 'fitem active');
  all.dataset.kind = 'all';
  all.innerHTML = `<span>全部条目</span><b>${state.items.length}</b>`;
  box.appendChild(all);

  const fav = el('div', 'fitem');
  fav.dataset.kind = 'fav';
  fav.innerHTML = `<span>★ 收藏</span><b>${state.items.filter((i) => i.favorite).length}</b>`;
  box.appendChild(fav);

  // 「类型」只在库里存在登录以外的条目时才出现；全库都是登录时它是噪音
  const typesPresent = [1, 2, 3, 4].filter((t) => itemsByType(t).length);
  if (typesPresent.length > 1) {
    box.appendChild(el('div', 'fgroup', '类型'));
    typesPresent.forEach((t) => {
      const n = itemsByType(t).length;
      const d = el('div', 'fitem');
      d.dataset.kind = 'type';
      d.dataset.value = String(t);
      d.innerHTML = `<span>${TYPE_NAME[t]}</span><b>${n}</b>`;
      box.appendChild(d);
    });
  }

  if (state.folders.length) {
    const gh = el('div', 'fgroup');
    gh.innerHTML = '分组<small>拖拽 · 右键管理</small>';
    box.appendChild(gh);
    orderedFolders().forEach((f) => {
      const n = state.items.filter((i) => i.folderId === f.id).length;
      const d = el('div', 'fitem');
      d.dataset.kind = 'folder';
      d.dataset.value = f.id;
      d.dataset.folder = f.id;
      d.innerHTML = `<span></span><b>${n}</b>`;
      d.querySelector('span').textContent = f.name;
      d.title = '拖动调整顺序 · 右键增删改';
      d.draggable = true;
      d.addEventListener('dragstart', (ev) => {
        ev.dataTransfer.setData('application/x-vault-folder', f.id);
        ev.dataTransfer.effectAllowed = 'move';
        d.classList.add('dragging');
      });
      d.addEventListener('dragend', () => d.classList.remove('dragging'));
      d.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        // 有内容的分组：重命名放首位（日常改名字最频繁）；空分组：新建放首位
        const menu =
          n > 0
            ? [
                { label: '重命名分组…', run: () => renameFolder(f.id) },
                { label: '新建分组…', run: newFolder },
                { label: '删除分组', danger: true, run: () => deleteFolder(f.id) },
              ]
            : [
                { label: '新建分组…', run: newFolder },
                { label: '重命名分组…', run: () => renameFolder(f.id) },
                { label: '删除分组', danger: true, run: () => deleteFolder(f.id) },
              ];
        showCtx(ev.clientX, ev.clientY, menu);
      });
      box.appendChild(d);
    });
    const ns = state.items.filter((i) => !i.folderId).length;
    const d = el('div', 'fitem');
    d.dataset.kind = 'folder';
    d.dataset.value = '';
    d.dataset.folder = '';
    d.innerHTML = `<span>未分组</span><b>${ns}</b>`;
    d.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      showCtx(ev.clientX, ev.clientY, [{ label: '新建分组…', run: newFolder }]);
    });
    box.appendChild(d);
  }

  // 分组栏空白处右键 = 新建分组
  if (!box.dataset.ctxBound) {
    box.dataset.ctxBound = '1';
    box.addEventListener('contextmenu', (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest('.fitem')) return;
      ev.preventDefault();
      showCtx(ev.clientX, ev.clientY, [{ label: '新建分组…', run: newFolder }]);
    });
  }

  box.querySelectorAll('.fitem').forEach((n) => {
    n.classList.toggle(
      'active',
      (state.typeFilter === 'all' && state.folderFilter === 'all' && n.dataset.kind === 'all') ||
        (state.typeFilter === 'fav' && n.dataset.kind === 'fav') ||
        (state.typeFilter === 'type' && n.dataset.kind === 'type' && n.dataset.value === String(state.typeFilterValue)) ||
        (state.typeFilter === 'folder' && n.dataset.kind === 'folder' && n.dataset.value === state.folderFilter)
    );
    n.onclick = () => {
      if (n.dataset.kind === 'all') {
        state.typeFilter = 'all';
        state.folderFilter = 'all';
      } else if (n.dataset.kind === 'fav') {
        state.typeFilter = 'fav';
        state.folderFilter = 'all';
      } else if (n.dataset.kind === 'type') {
        state.typeFilter = 'type';
        state.typeFilterValue = Number(n.dataset.value);
        state.folderFilter = 'all';
      } else {
        state.typeFilter = 'folder';
        state.folderFilter = n.dataset.value;
      }
      renderFilters();
      renderList();
    };
  });

  /* 分组作为拖放目标：条目拖上来=归类；分组拖上来=调整顺序 */
  box.querySelectorAll('.fitem[data-folder]').forEach((n) => {
    const isFolderDrag = (e) => Array.from(e.dataTransfer.types || []).includes('application/x-vault-folder');
    const isItemDrag = (e) => Array.from(e.dataTransfer.types || []).includes('text/plain');
    n.addEventListener('dragover', (e) => {
      if (!isFolderDrag(e) && !isItemDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (isFolderDrag(e)) {
        const r = n.getBoundingClientRect();
        n.classList.toggle('drop-after', e.clientY > r.top + r.height / 2);
      }
      n.classList.add('drop');
    });
    n.addEventListener('dragleave', (e) => {
      if (e.relatedTarget && n.contains(e.relatedTarget)) return;
      n.classList.remove('drop', 'drop-after');
    });
    n.addEventListener('drop', (e) => {
      e.preventDefault();
      const r = n.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      n.classList.remove('drop', 'drop-after');
      const fid = e.dataTransfer.getData('application/x-vault-folder');
      if (fid) {
        reorderFolder(fid, n.dataset.folder || '', after);
        return;
      }
      const id = e.dataTransfer.getData('text/plain');
      if (id) moveItemToFolder(id, n.dataset.folder || '');
    });
  });

  /* 拖拽中顺带清掉残留的高亮 */
  box.addEventListener('dragend', () => {
    box.querySelectorAll('.fitem.drop, .fitem.drop-after').forEach((x) => x.classList.remove('drop', 'drop-after'));
  });
}

/* ---------- 中间列表 ---------- */
function matches(item, kw) {
  if (!kw) return true;
  const k = kw.toLowerCase();
  const hay = [
    item.name,
    item.login && item.login.username,
    item.login && item.login.totp,
    item.notes,
    item.card && item.card.cardholderName,
    item.card && item.card.number,
    item.identity && (item.identity.firstName + item.identity.lastName),
    item.identity && item.identity.email,
    item.identity && item.identity.username,
    (item.login && item.login.uris ? item.login.uris.map((u) => u.uri).join(' ') : ''),
    (item.fields || []).map((f) => f.name + ' ' + f.value).join(' '),
    folderName(item.folderId),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return hay.includes(k);
}

function baseList() {
  if (!state.base) {
    state.base = state.items.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', 'zh-CN'));
  }
  return state.base;
}

function invalidateBase() {
  state.base = null;
}

function currentItems() {
  let list = baseList().slice();
  if (state.typeFilter === 'fav') list = list.filter((i) => i.favorite);
  else if (state.typeFilter === 'type') list = list.filter((i) => i.type === state.typeFilterValue);
  else if (state.typeFilter === 'folder') list = list.filter((i) => (i.folderId || '') === state.folderFilter);
  if (state.kw) list = list.filter((i) => matches(i, state.kw));
  return applyItemOrder(list);
}

function subtitle(item) {
  const folder = folderName(item.folderId);
  if (item.type === 1) {
    const u = item.login && item.login.username;
    const first = item.login && item.login.uris && item.login.uris[0] && item.login.uris[0].uri;
    const note = (item.notes || '').split('\n')[0].slice(0, 46);
    return u || first || note || folder || '登录条目';
  }
  if (item.type === 3) return (item.card && item.card.brand) || '银行卡';
  if (item.type === 4) return [getPath(item, 'identity.firstName'), getPath(item, 'identity.email')].filter(Boolean).join(' · ') || '身份信息';
  return (item.notes || '').split('\n')[0].slice(0, 46) || '安全笔记';
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function rowOf(ev) {
  const t = ev.target && ev.target.closest ? ev.target.closest('#list .row') : null;
  return t && t.dataset.id ? t : null;
}

/* 列表用一次性 innerHTML 渲染 + 事件委托，1184 条也只有几十毫秒，不再每条挂 6 个监听 */
function bindListEvents(box) {
  if (box.dataset.bound === '1') return;
  box.dataset.bound = '1';
  let dragId = null;

  box.addEventListener('click', (ev) => {
    const row = rowOf(ev);
    if (row) selectItem(row.dataset.id);
  });

  box.addEventListener('dragstart', (ev) => {
    const row = rowOf(ev);
    if (!row) return;
    dragId = row.dataset.id;
    try {
      ev.dataTransfer.setData('application/x-vault-item', dragId);
      ev.dataTransfer.setData('text/plain', dragId);
      ev.dataTransfer.effectAllowed = 'move';
    } catch (_) {}
    row.classList.add('dragging');
  });

  box.addEventListener('dragend', (ev) => {
    const row = rowOf(ev);
    if (row) row.classList.remove('dragging');
    clearDropHint();
    dragId = null;
  });

  box.addEventListener('dragover', (ev) => {
    const types = Array.prototype.slice.call((ev.dataTransfer && ev.dataTransfer.types) || []);
    if (types.indexOf('application/x-vault-item') < 0) return;
    const row = rowOf(ev);
    if (!row) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
    const r = row.getBoundingClientRect();
    const after = ev.clientY > r.top + r.height / 2;
    clearDropHint();
    row.classList.add(after ? 'drop-after' : 'drop-before');
  });

  box.addEventListener('dragleave', (ev) => {
    const row = rowOf(ev);
    if (row) row.classList.remove('drop-before', 'drop-after');
  });

  box.addEventListener('drop', (ev) => {
    const row = rowOf(ev);
    if (!row) return;
    let moveId = dragId;
    try {
      moveId = ev.dataTransfer.getData('application/x-vault-item') || dragId;
    } catch (_) {}
    if (!moveId) return;
    ev.preventDefault();
    ev.stopPropagation();
    const r = row.getBoundingClientRect();
    const after = ev.clientY > r.top + r.height / 2;
    clearDropHint();
    reorderItem(moveId, row.dataset.id, after);
  });

  box.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    const row = rowOf(ev);
    if (!row) {
      showCtx(ev.clientX, ev.clientY, [{ label: '新建条目…', run: createNew }]);
      return;
    }
    const item = (state.items || []).find((x) => x.id === row.dataset.id);
    if (!item) return;
    const pinned = isPinned(item.id);
    const list = currentItems();
    const at = list.findIndex((x) => x.id === item.id);
    showCtx(ev.clientX, ev.clientY, [
      {
        label: '复制密码',
        disabled: !(item.login && item.login.password),
        run: () => copy(item.login.password, '密码'),
      },
      {
        label: item.favorite ? '取消收藏' : '收藏',
        run: () => toggleFavorite(item),
      },
      {
        label: pinned ? '取消置顶' : '置顶',
        run: () => {
          setPinned(item.id, !pinned);
          renderList();
          status(pinned ? '已取消置顶' : `已置顶「${item.name || '未命名'}」`, 'ok');
        },
      },
      { label: '上移一位', disabled: at <= 0, run: () => moveItemBy(item.id, -1) },
      { label: '下移一位', disabled: at >= list.length - 1, run: () => moveItemBy(item.id, 1) },
      { label: '新建条目…', run: createNew },
      { label: '删除', danger: true, run: () => deleteItemById(item.id) },
    ]);
  });
}

function renderList() {
  const box = $('#list');
  const list = currentItems();
  $('#listCount').textContent = `${list.length} 条`;
  bindListEvents(box);
  if (!list.length) {
    box.innerHTML = '<div class="empty">没有匹配的条目</div>';
    return;
  }
  const html = list
    .map((item) => {
      const icon = item.type === 2 ? '▤' : item.type === 3 ? '▥' : item.type === 4 ? '☺' : '●';
      const cls =
        'row' + (item.id === state.selId ? ' active' : '') + (item.favorite ? ' fav' : '');
      return (
        `<div class="${cls}" draggable="true" data-id="${esc(item.id)}">` +
        `<div class="ic">${icon}</div>` +
        `<div class="mid"><div class="t">${esc(item.name || '(未命名)')}</div><div class="s">${esc(subtitle(item))}</div></div>` +
        (isPinned(item.id) ? '<div class="pin">📌</div>' : '') +
        (item.favorite ? '<div class="star">★</div>' : '') +
        '</div>'
      );
    })
    .join('');
  box.innerHTML = html;
}

/* ---------- 右侧详情 ---------- */
function clearDetail() {
  state.selId = null;
  state.work = null;
  state.isNew = false;
  $('#detail').innerHTML = '<div class="empty">选择左侧条目查看全部字段</div>';
}

/* 切换条目前把未保存的修改静默写回并同步，避免“改了没保存就切走” */
function flushPending() {
  if (!state.dirty || state.isNew || !state.work || !state.selId) return;
  const prev = deepCopy(state.work);
  state.dirty = false;
  window.vault
    .saveItem(prev)
    .then(() => window.vault.sync())
    .then(() => status('上一条修改已自动保存并同步', 'ok'))
    .catch((e) => status('自动保存失败：' + (e.message || e), 'err'));
}

function selectItem(id, keepScroll) {
  const item = state.items.find((x) => x.id === id);
  if (!item) return;
  if (state.selId && state.selId !== id) flushPending();
  state.selId = id;
  state.isNew = false;
  state.work = deepCopy(item);
  renderList();
  renderDetail();
  if (!keepScroll) scrollDetailTop();
}

function field(label, path, opts) {
  const o = opts || {};
  const wrap = el('div', 'fld' + (o.wide ? ' wide' : ''));
  const lab = el('label', null, label);
  wrap.appendChild(lab);
  const holder = el('div', 'inp');
  let input;
  if (o.textarea) {
    input = el('textarea');
    input.rows = o.rows || 4;
    input.value = getPath(state.work, path) || '';
    input.oninput = () => {
      setPath(state.work, path, input.value);
      markDirty();
    };
  } else if (o.select) {
    input = el('select');
    o.select.forEach((opt) => {
      const op = el('option', null, opt.label);
      op.value = opt.value;
      input.appendChild(op);
    });
    input.value = getPath(state.work, path) || '';
    input.onchange = () => {
      setPath(state.work, path, input.value);
      markDirty();
    };
  } else {
    input = el('input');
    input.type = o.password ? 'password' : 'text';
    input.value = getPath(state.work, path) || '';
    if (o.readonly) input.readOnly = true;
    input.oninput = () => {
      setPath(state.work, path, input.value);
      markDirty();
    };
    if (o.password) {
      const eye = el('button', 'mini', '👁');
      eye.title = '显示/隐藏';
      eye.onclick = () => {
        input.type = input.type === 'password' ? 'text' : 'password';
      };
      holder.appendChild(eye);
    }
    if (o.copy) {
      const c = el('button', 'mini', '⧉');
      c.title = '复制';
      c.onclick = () => copy(input.value, label);
      holder.appendChild(c);
    }
  }
  holder.insertBefore(input, holder.firstChild);
  wrap.appendChild(holder);
  return wrap;
}

function markDirty() {
  state.dirty = true;
  updateSaveBar();
}

function updateSaveBar() {
  const b = $('#saveBar');
  if (!b) return;
  b.classList.toggle('dirty', state.dirty);
  const btn = b.querySelector('button.primary');
  if (btn) {
    if (state.isNew) btn.textContent = state.dirty ? '创建并同步' : '创建';
    else btn.textContent = state.dirty ? '保存并同步' : '保存';
  }
}

function section(title) {
  const s = el('div', 'sec');
  s.appendChild(el('h3', null, title));
  return s;
}

const IDENTITY_FIELDS = [
  ['称谓', 'identity.title'],
  ['名', 'identity.firstName'],
  ['中间名', 'identity.middleName'],
  ['姓', 'identity.lastName'],
  ['用户名', 'identity.username'],
  ['公司', 'identity.company'],
  ['电子邮箱', 'identity.email'],
  ['电话', 'identity.phone'],
  ['地址 1', 'identity.address1'],
  ['地址 2', 'identity.address2'],
  ['地址 3', 'identity.address3'],
  ['城市', 'identity.city'],
  ['州/省', 'identity.state'],
  ['邮编', 'identity.postalCode'],
  ['国家', 'identity.country'],
  ['SSN', 'identity.ssn'],
  ['护照号', 'identity.passportNumber'],
  ['驾照号', 'identity.licenseNumber'],
];

function scrollDetailTop() {
  const b = document.querySelector('#detail .dbody');
  if (b) b.scrollTop = 0;
}

function renderDetail() {
  const it = state.work;
  const box = $('#detail');
  box.innerHTML = '';
  // 滚动区与底部操作条分离：操作条永远贴在窗口底部
  const body = el('div', 'dbody');
  box.appendChild(body);

  const head = el('div', 'dhead');
  const title = el('div', 'dtitle', it.name || '(未命名)');
  head.appendChild(title);
  // 登录是默认类型，不占位置；安全笔记/银行卡/身份才标出来
  if (it.type && it.type !== 1) head.appendChild(el('span', 'badge', TYPE_NAME[it.type] || '未知'));
  if (it.favorite) head.appendChild(el('span', 'badge gold', '★ 收藏'));

  /* 分组下拉：挪到标题行右侧 */
  const folderOpts = [{ value: '', label: '（未分组）' }].concat(
    orderedFolders().map((f) => ({ value: f.id, label: f.name }))
  );
  const fsel = el('select', 'dsel');
  fsel.title = '所属分组';
  folderOpts.forEach((o) => {
    const op = el('option', null, o.label);
    op.value = o.value;
    fsel.appendChild(op);
  });
  fsel.value = it.folderId || '';
  fsel.onchange = () => {
    it.folderId = fsel.value || null;
    markDirty();
    status('分组已改，点保存生效');
  };
  head.appendChild(fsel);
  body.appendChild(head);

  /* 基本信息 */
  const s1 = section('基本信息');
  const grid = el('div', 'grid');
  grid.appendChild(field('标题', 'name'));
  s1.appendChild(grid);
  body.appendChild(s1);

  /* 类型字段 */
  if (it.type === 1) {
    const s = section('登录信息');
    const g = el('div', 'grid');
    g.appendChild(field('用户名', 'login.username', { copy: true }));
    g.appendChild(field('密码', 'login.password', { password: true, copy: true }));
    if (SHOW_TOTP || (it.login.totp && String(it.login.totp).trim())) {
      g.appendChild(field('验证码密钥 (TOTP)', 'login.totp', { copy: true }));
    }
    const uriBox = el('div', 'uris');
    uriBox.appendChild(el('label', null, '网址（可多条）'));
    (it.login.uris || []).forEach((u, i) => {
      const row = el('div', 'urirow');
      const inp = el('input');
      inp.value = u.uri || '';
      inp.oninput = () => {
        it.login.uris[i].uri = inp.value;
        markDirty();
      };
      const del = el('button', 'mini', '✕');
      del.onclick = () => {
        it.login.uris.splice(i, 1);
        markDirty();
        renderDetail();
      };
      const go = el('button', 'mini', '↗');
      go.title = '在浏览器打开';
      go.onclick = () => window.utools.shellOpenExternal(inp.value);
      const cp = el('button', 'mini', '⧉');
      cp.onclick = () => copy(inp.value, '网址');
      row.appendChild(inp);
      row.appendChild(cp);
      row.appendChild(go);
      row.appendChild(del);
      uriBox.appendChild(row);
    });
    const add = el('button', 'mini wide', '+ 添加网址');
    add.onclick = () => {
      it.login.uris = it.login.uris || [];
      it.login.uris.push({ match: null, uri: '' });
      markDirty();
      renderDetail();
    };
    uriBox.appendChild(add);
    s.appendChild(g);
    s.appendChild(uriBox);
    body.appendChild(s);
  } else if (it.type === 3) {
    const s = section('银行卡');
    const g = el('div', 'grid');
    g.appendChild(field('持卡人', 'card.cardholderName'));
    g.appendChild(field('品牌', 'card.brand'));
    g.appendChild(field('卡号', 'card.number', { copy: true }));
    g.appendChild(field('有效期月', 'card.expMonth'));
    g.appendChild(field('有效期年', 'card.expYear'));
    g.appendChild(field('安全码', 'card.code', { password: true, copy: true }));
    s.appendChild(g);
    body.appendChild(s);
  } else if (it.type === 4) {
    const s = section('身份信息');
    const g = el('div', 'grid');
    IDENTITY_FIELDS.forEach(([label, path]) => g.appendChild(field(label, path, { copy: true })));
    s.appendChild(g);
    body.appendChild(s);
  }

  /* 自定义字段 */
  const s3 = section('自定义字段');
  const fields = (it.fields || []).slice();
  if (!fields.length) s3.appendChild(el('div', 'muted', '暂无自定义字段'));
  fields.forEach((f, i) => {
    const card = el('div', 'cfcard');

    const l1 = el('div', 'line');
    const nameInp = el('input', 'grow');
    nameInp.placeholder = '字段名';
    nameInp.value = f.name || '';
    nameInp.oninput = () => {
      it.fields[i].name = nameInp.value;
      markDirty();
    };
    const typeSel = el('select');
    [0, 1, 2].forEach((t) => {
      const o = el('option', null, FIELD_TYPE[t]);
      o.value = String(t);
      typeSel.appendChild(o);
    });
    typeSel.value = String(f.type == null ? 0 : f.type);
    typeSel.onchange = () => {
      it.fields[i].type = Number(typeSel.value);
      markDirty();
      renderDetail();
    };
    const del = el('button', 'mini', '✕');
    del.title = '删除该字段';
    del.onclick = () => {
      it.fields.splice(i, 1);
      markDirty();
      renderDetail();
    };
    l1.appendChild(nameInp);
    l1.appendChild(typeSel);
    l1.appendChild(del);

    const l2 = el('div', 'line');
    if (Number(f.type) === 2) {
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = String(f.value).toLowerCase() === 'true';
      cb.onchange = () => {
        it.fields[i].value = cb.checked ? 'true' : 'false';
        markDirty();
      };
      const lab = el('label', 'inline', '值（布尔）');
      l2.appendChild(lab);
      l2.appendChild(cb);
    } else {
      const valInp = el('input', 'grow');
      valInp.placeholder = '值';
      valInp.value = f.value || '';
      if (Number(f.type) === 1) valInp.type = 'password';
      valInp.oninput = () => {
        it.fields[i].value = valInp.value;
        markDirty();
      };
      const cp = el('button', 'mini', '⧉');
      cp.title = '复制';
      cp.onclick = () => copy(valInp.value, f.name || '字段值');
      l2.appendChild(valInp);
      l2.appendChild(cp);
    }

    card.appendChild(l1);
    card.appendChild(l2);
    s3.appendChild(card);
  });
  const addF = el('button', 'mini wide', '+ 添加自定义字段');
  addF.onclick = () => {
    it.fields = it.fields || [];
    it.fields.push({ name: '', value: '', type: 0 });
    markDirty();
    renderDetail();
  };
  s3.appendChild(addF);

  /* 备注 */
  const s4 = section('备注');
  s4.appendChild(field('说明', 'notes', { textarea: true, rows: 5, wide: true }));
  body.appendChild(s4);

  /* 自定义字段（按要求放在备注下面） */
  body.appendChild(s3);

  /* 元信息 */
  const s5 = section('元信息（只读）');
  const meta = el('div', 'meta');
  const rows = [
    ['条目 ID', it.id],
    ['类型', `${TYPE_NAME[it.type] || it.type}（type=${it.type}）`],
    ['创建时间', fmtDate(it.creationDate)],
    ['修改时间', fmtDate(it.revisionDate)],
    ['收藏', it.favorite ? '是' : '否'],
    ['组织 ID', it.organizationId || '（个人）'],
    ['字段数', `${(it.fields || []).length} 个自定义字段 / ${(it.login && it.login.uris ? it.login.uris.length : 0)} 个网址`],
  ];
  rows.forEach(([k, v]) => {
    const r = el('div', 'metarow');
    r.appendChild(el('span', 'k', k));
    const val = el('span', 'v', v || '—');
    val.title = v || '';
    r.appendChild(val);
    r.appendChild(el('button', 'mini', '⧉')).onclick = () => copy(v, k);
    meta.appendChild(r);
  });
  s5.appendChild(meta);
  body.appendChild(s5);

  /* 底部操作条 */
  const bar = el('div', 'savebar');
  bar.id = 'saveBar';
  const left = el('div', 'left');
  const favBtn = el('button', 'btn', it.favorite ? '★ 取消收藏' : '☆ 收藏');
  favBtn.onclick = () => {
    it.favorite = !it.favorite;
    markDirty();
    renderDetail();
  };
  left.appendChild(favBtn);
  const delBtn = el('button', 'btn danger', '删除');
  delBtn.onclick = () => {
    if (state.isNew) {
      clearDetail();
      renderList();
      status('已取消新建');
      return;
    }
    // 统一走 deleteItemById：弹窗确认 + 删服务端 + 同步 + 刷新
    deleteItemById(state.selId || (state.work && state.work.id) || it.id);
  };
  left.appendChild(delBtn);
  bar.appendChild(left);

  const right = el('div', 'right');
  const saveBtn = el('button', 'btn primary', state.dirty ? '保存并同步' : '保存');
  saveBtn.onclick = save;
  right.appendChild(saveBtn);
  bar.appendChild(right);
  box.appendChild(bar);
  updateSaveBar();
}

/* ---------- 保存 ---------- */
async function save() {
  if (!state.work) return;
  const it = state.work;
  if (state.isNew) return createSave(it);
  const t0 = Date.now();
  status('正在保存到服务端…');
  try {
    await window.vault.saveItem(it);
    const msg = await autoSync();
    state.dirty = false;
    await reload();
    selectItem(it.id, true);
    status(`保存成功 ${Date.now() - t0} ms · ${msg}`, 'ok');
  } catch (e) {
    status('保存失败：' + (e.message || e), 'err');
  }
}

/* ---------- 新建 ---------- */
function blankItem(type) {
  const base = {
    organizationId: null,
    folderId: null,
    type: type || 1,
    name: '新建条目',
    notes: '',
    favorite: false,
    fields: [],
  };
  if ((type || 1) === 1) base.login = { uris: [], username: '', password: '', totp: null };
  if (type === 3) base.card = { cardholderName: '', brand: '', number: '', expMonth: '', expYear: '', code: '' };
  if (type === 4) base.identity = { title: '', firstName: '', middleName: '', lastName: '', address1: '', city: '', state: '', postalCode: '', country: '', company: '', email: '', phone: '', ssn: '', username: '', passportNumber: '', licenseNumber: '' };
  if (type === 2) base.secureNote = { type: 0 };
  return base;
}

/* Electron 不支持 window.prompt，改为在右栏直接编辑一条草稿再创建 */
function createNew() {
  flushPending();
  const it = blankItem(1);
  it.name = '';
  state.isNew = true;
  state.selId = null;
  state.work = it;
  state.dirty = true;
  renderList();
  renderDetail();
  updateSaveBar();
  scrollDetailTop();
  status('填写标题后点「创建并同步」', 'ok');
  const first = $('#detail input');
  if (first) {
    first.focus();
    first.select();
  }
}

async function createSave(it) {
  if (!it.name || !it.name.trim()) {
    status('标题不能为空', 'err');
    const first = $('#detail input');
    if (first) first.focus();
    return;
  }
  const t0 = Date.now();
  status('正在创建…');
  try {
    const r = await window.vault.createItem(it);
    const id = (r && r.id) || (r && r.item && r.item.id);
    const msg = await autoSync();
    state.isNew = false;
    state.dirty = false;
    await reload();
    if (id) {
      // 新建的条目排到最顶上
      putItemOnTop(id);
      selectItem(id);
    } else clearDetail();
    status(`已创建 ${Date.now() - t0} ms · ${msg}`, 'ok');
  } catch (e) {
    status('创建失败：' + (e.message || e), 'err');
  }
}

/* ---------- 事件 ---------- */
let searchTimer = null;
$('#q').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  const v = e.target.value.trim();
  searchTimer = setTimeout(() => {
    state.kw = v;
    renderList();
  }, 120);
});
$('#q').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const rows = Array.from(document.querySelectorAll('#list .row'));
    if (!rows.length) return;
    const idx = rows.findIndex((r) => r.classList.contains('active'));
    let next = e.key === 'ArrowDown' ? idx + 1 : idx - 1;
    if (next < 0) next = rows.length - 1;
    if (next >= rows.length) next = 0;
    rows[next].click();
    rows[next].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') {
    const first = document.querySelector('#list .row');
    if (first) first.click();
  }
});
$('#btnSync').onclick = async () => {
  status('正在同步…');
  const t0 = Date.now();
  try {
    await window.vault.sync();
    await reload();
    status(`同步完成 ${Date.now() - t0} ms`, 'ok');
  } catch (e) {
    status('同步失败：' + (e.message || e), 'err');
  }
};
$('#btnNew').onclick = createNew;
const btnCfg = $('#btnCfg');
if (btnCfg) btnCfg.onclick = () => openSettings(false);
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    save();
  }
});

window.__vaultUI = { openSettings, reload };

// 每次进入插件都把焦点放回搜索框；带文本进入时直接当关键词搜
try {
  if (window.utools && window.utools.onPluginEnter) {
    // uTools 进入插件时会把「唤起用的关键字」当 payload 传进来（点卡片打开就是插件名），
    // 那不是用户想搜的词，直接忽略，避免搜索框莫名出现「bitwarden密码库」
    const SELF_WORDS = ['bitwarden密码库', '密码库', 'bwv', 'mima', 'bitwarden', 'vault'];
    window.utools.onPluginEnter(({ type, payload }) => {
      focusSearch();
      const p = String(payload || '').trim();
      if (type === 'text' && p && !SELF_WORDS.includes(p.toLowerCase())) {
        const q = $('#q');
        if (q) { q.value = p; renderList(); }
      }
    });
  }
} catch (_) {}

boot();
