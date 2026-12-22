// store.js — 列宽、分组顺序、条目排序/置顶（本机记忆）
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
  if (previewWriteBlocked()) return '只读快照预览期间未同步';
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
  if (previewWriteBlocked()) return;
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
  if (previewWriteBlocked()) return;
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