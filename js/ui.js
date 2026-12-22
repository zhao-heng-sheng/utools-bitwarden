// ui.js — 弹窗、右键菜单、拖动、主题、密码生成器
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
      if (e.key === 'Escape') {
        e.stopPropagation();
        close(null);
      }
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
  if (previewWriteBlocked()) return;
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
  if (previewWriteBlocked()) return;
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
  if (previewWriteBlocked()) return;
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
  if (previewWriteBlocked()) return;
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