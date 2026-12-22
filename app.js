// app.js — 主界面：缓存、过滤、列表、详情、保存
/* ---------- 加载 ---------- */
function focusSearch() {
  const q = $('#q');
  if (!q) return;
  requestAnimationFrame(() => { try { q.focus(); q.select(); } catch (_) {} });
}

/* ---------- 操作图标：统一内联 SVG，放大并按按钮中心对齐 ---------- */
const ICON_BODIES = {
  refresh: '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>',
  restore: '<path d="M3 12a9 9 0 1 0 2.64-6.36L3 8"/><path d="M3 3v5h5"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  generate: '<g transform="translate(-0.775 0.6)"><path d="M4.2 19.8 13.4 10.6" stroke-width="2.2"/><path d="m17.2 3.4 1.15 2.65 2.65 1.15-2.65 1.15-1.15 2.65-1.15-2.65-2.65-1.15 2.65-1.15Z" fill="currentColor" stroke="none"/><path d="M6.6 3v4.4M4.4 5.2h4.4" stroke-width="1.8"/><circle cx="20.2" cy="15.2" r="1.15" fill="currentColor" stroke="none"/></g>',
  eye: '<path d="M2.2 12S5.8 5.5 12 5.5 21.8 12 21.8 12 18.2 18.5 12 18.5 2.2 12 2.2 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M2.8 12s3.5-6.2 9.2-6.2S21.2 12 21.2 12s-3.5 6.2-9.2 6.2S2.8 12 2.8 12Z"/><circle cx="12" cy="12" r="2.8"/><path d="M4.5 4.5 19.5 19.5"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  close: '<path d="M5.2 5.2 18.8 18.8M18.8 5.2 5.2 18.8"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  star: '<g transform="translate(0 0.655)"><path d="m12 3.2 2.65 5.37 5.91.86-4.28 4.17 1.01 5.89L12 16.71l-5.29 2.78 1.01-5.89-4.28-4.17 5.91-.86Z"/></g>',
  starFilled: '<g transform="translate(0 0.655)"><path d="m12 3.2 2.65 5.37 5.91.86-4.28 4.17 1.01 5.89L12 16.71l-5.29 2.78 1.01-5.89-4.28-4.17 5.91-.86Z" fill="currentColor" stroke="none"/></g>',
};
function uiIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.innerHTML = ICON_BODIES[name] || '';
  return svg;
}
function iconButton(name, title) {
  const b = el('button', 'mini iconbtn');
  b.type = 'button';
  b.title = title;
  b.setAttribute('aria-label', title);
  b.appendChild(uiIcon(name));
  return b;
}

function agoText(ts) {
  if (!ts) return '未知时间';
  const d = Math.max(0, Date.now() - ts);
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  return Math.floor(d / 86400000) + ' 天前';
}


/* ---------- 系统加密快照：只读预览，等待实时核实 ---------- */
function previewClock(ts) {
  const d = new Date(ts);
  if (isNaN(d)) return '未知时间';
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
function previewConfigKey(s) {
  if (!s) return '';
  return [s.serverUrl, s.email, s.cliPath, s.cliHash, s.rememberPassword, s.caPath].map((v) => String(v == null ? '' : v)).join('\u0000');
}
function clearPreviewBadge() {
  const b = document.getElementById('previewBadge');
  if (b) b.remove();
}
function clearPreviewState() {
  state.preview = null;
  clearPreviewBadge();
}
function showSecurePreview() {
  try {
    if (typeof window.vault.readSecureCache !== 'function') return false;
    const c = window.vault.readSecureCache();
    if (!c || !c.ok) return false;
    const items = Array.isArray(c.items) ? c.items.filter((i) => i && typeof i === 'object' && i.id && !i.deletedDate) : null;
    if (!items) return false;
    state.items = items;
    invalidateBase();
    state.folders = Array.isArray(c.folders) ? c.folders.filter((f) => f && typeof f === 'object' && f.id) : [];
    applyFolderOrder();
    state.trash = Array.isArray(c.trash) ? c.trash.filter((i) => i && typeof i === 'object' && i.id && i.deletedDate).sort((a, b) =>
      (Date.parse(b.deletedDate) || 0) - (Date.parse(a.deletedDate) || 0) ||
      String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN')) : [];
    state.trashLoaded = true;
    state.trashError = '';
    state.trashView = false;
    state.selId = null;
    state.work = null;
    state.dirty = false;
    state.isNew = false;
    state.preview = { savedAt: c.savedAt, configKey: previewConfigKey(window.vault.settings()) };
    clearPreviewBadge();
    const head = document.querySelector('.listhead');
    if (head) {
      const badge = el('span', 'preview-badge', '只读 · 系统加密快照预览');
      badge.id = 'previewBadge';
      badge.title = '快照保存于 ' + previewClock(c.savedAt) + '；正在联网核实，成功后替换为最新数据';
      head.appendChild(badge);
    }
    clearDetail();
    renderFilters();
    renderList();
    status('只读快照预览：保存于 ' + previewClock(c.savedAt) + '；正在联网核实并读取最新数据…', '');
    return true;
  } catch (_) {
    clearPreviewState();
    return false;
  }
}

// 预览详情不挂任何输入控件、保存条或复制按钮，防止旧快照被误当作实时数据修改。
function renderPreviewDetail(it) {
  const box = $('#detail');
  box.innerHTML = '';
  const body = el('div', 'dbody');
  box.appendChild(body);
  const head = el('div', 'dhead');
  head.appendChild(el('div', 'dtitle', it.name || '(未命名)'));
  if (it.type && it.type !== 1) head.appendChild(el('span', 'badge', TYPE_NAME[it.type] || '未知'));
  if (it.favorite) head.appendChild(el('span', 'badge gold', '★ 收藏'));
  head.appendChild(el('span', 'badge', '只读快照'));
  body.appendChild(head);
  const saved = state.preview && state.preview.savedAt;
  body.appendChild(el('div', 'preview-notice', '系统加密快照，保存于 ' + previewClock(saved) + '。内容可能已过期，仅供只读预览；联网核实成功后替换，失败会立即清空。'));
  const s1 = section('条目摘要（只读）');
  const meta = el('div', 'meta');
  const add = (k, v) => {
    if (v == null || v === '') return;
    const row = el('div', 'metarow');
    row.appendChild(el('span', 'k', k));
    const val = String(v);
    const n = el('span', 'v', val);
    n.title = val.length > 200 ? val.slice(0, 200) + '…' : val;
    row.appendChild(n);
    row.appendChild(el('span'));
    meta.appendChild(row);
  };
  add('标题', it.name);
  add('类型', TYPE_NAME[it.type] || String(it.type || ''));
  add('分组', folderName(it.folderId) || '未分组');
  if (it.login) {
    add('用户名', it.login.username);
    add('网址', (it.login.uris || []).map((u) => u && u.uri).filter(Boolean).join('  ·  '));
    add('密码', it.login.password ? '••••••••（预览不显示；联网核实后查看）' : '');
  }
  if (it.card) {
    add('持卡人', it.card.cardholderName);
    add('卡号', it.card.number ? '•••• ' + String(it.card.number).replace(/\s/g, '').slice(-4) : '');
  }
  if (it.identity) {
    add('姓名', [it.identity.firstName, it.identity.lastName].filter(Boolean).join(' '));
    add('邮箱', it.identity.email);
  }
  (Array.isArray(it.fields) ? it.fields : []).forEach((f) => {
    if (!f) return;
    add(f.name || '自定义字段', Number(f.type) === 1 && f.value ? '••••••••（隐藏）' : f.value);
  });
  s1.appendChild(meta);
  body.appendChild(s1);
  if (it.notes) {
    const s2 = section('备注（只读）');
    s2.appendChild(el('div', 'preview-text', String(it.notes)));
    body.appendChild(s2);
  }
  body.appendChild(el('div', 'preview-foot', '没有写入任何改动。等待后台实时读取完成后，可查看完整字段并进行编辑。'));
  box.scrollTop = 0;
}

async function boot() {
  applyTheme();
  initSplitters();
  focusSearch();
  // 先展示系统安全存储中的旧快照（只读），不等待自动识别、CLI 解锁或本地服务启动。
  if (typeof window.vault.readSecureCache === 'function') {
    const s0 = window.vault.settings();
    if (s0 && s0.cliExists && s0.configured) showSecurePreview();
  }
  if (window.vault && typeof window.vault.autoConfigure === 'function') {
    status(state.preview ? '只读快照预览中；正在自动识别本机 CLI 与 CA…' : '正在自动识别本机 CLI 与 CA…', '');
    let autoWatch = null;
    if (typeof window.vault.autoConfigureStatus === 'function') {
      const tick = () => {
        try {
          const a = window.vault.autoConfigureStatus();
          if (!a || !a.running) return;
          const detail = a.cli && a.cli.message ? a.cli.message : a.message;
          const ms = Math.max(0, Date.now() - (Number(a.startedAt) || Date.now()));
          status(String(detail || a.message || '正在自动识别本机环境…') + ' · 已识别 ' + (ms < 10000 ? (ms / 1000).toFixed(1) : Math.round(ms / 1000)) + ' 秒', '');
        } catch (_) {}
      };
      tick();
      autoWatch = setInterval(tick, 180);
    }
    try { await window.vault.autoConfigure(); } catch (_) {}
    finally {
      if (autoWatch) clearInterval(autoWatch);
    }
    try {
      const a = window.vault.autoConfigureStatus && window.vault.autoConfigureStatus();
      if (state.preview && previewConfigKey(window.vault.settings()) !== state.preview.configKey) {
        clearPreviewState();
        clearVaultView();
      }
      if (a && !a.running && a.phase === 'failed') status(a.message || '自动识别失败，可在设置中重试或手动选择', 'err');
    } catch (_) {}
  }
  const s = window.vault.settings();
  if (!s.cliExists) {
    if (state.preview) clearVaultView();
    status('未识别到可用的本机 Bitwarden CLI（' + ((window.vault.settings().cliLabel) || 'bw') + '），可按设置页提示重试自动识别或手动选择', 'err');
    openSettings(true);
    return;
  }
  if (!s.configured) {
    if (state.preview) clearVaultView();
    status('先完成连接设置', '');
    openSettings(true);
    return;
  }
  await reload(true);
}

async function reload(initial) {
  const fromPreview = !!state.preview;
  if (fromPreview) status('只读快照预览中；正在联网核实并读取最新数据…', '');
  else if (!initial || !state.items.length) status('正在解锁并读取…');
  const t0 = Date.now();
  try {
    const data = await window.vault.listAll();
    const liveItems = (data.items || []).filter((i) => !i.deletedDate);
    const liveFolders = data.folders || [];

    // 回收站单独读取，失败不能伪装成空回收站，也不能影响正常条目的使用
    let liveTrash = [];
    let liveTrashLoaded = false;
    let liveTrashError = '';
    try {
      const tr = await window.vault.listTrash();
      if (!tr || !Array.isArray(tr.items)) throw new Error('回收站列表格式异常');
      liveTrash = tr.items
        .filter((i) => i && i.id && i.deletedDate)
        .sort((a, b) => (Date.parse(b.deletedDate) || 0) - (Date.parse(a.deletedDate) || 0) ||
          String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN'));
      liveTrashLoaded = true;
    } catch (e) {
      liveTrashError = (e && e.message) || String(e);
    }
    // 在实时正常条目与回收站结果都到达前，继续保留带标记的只读预览并阻止写操作；
    // 两者到齐后一次性替换界面。回收站失败仍提交实时正常条目，但明确报错且不写快照。
    clearPreviewState();
    state.items = liveItems;
    invalidateBase();
    state.folders = liveFolders;
    applyFolderOrder();
    state.trash = liveTrash;
    state.trashLoaded = liveTrashLoaded;
    state.trashError = liveTrashError;
    const trashProblem = liveTrashError;

    if (trashProblem) status(`已载入 ${state.items.length} 条；回收站读取失败：${trashProblem}`, 'err');
    else status(`已载入 ${state.items.length} 条 · 回收站 ${state.trash.length} 条 · ${state.folders.length} 个分组 · ${Date.now() - t0} ms`, 'ok');
    if (initial && !trashProblem) {
      const st = await window.vault.status();
      if (st && st.lastSync) status(`已载入 ${state.items.length} 条 · 回收站 ${state.trash.length} 条（上次同步 ${fmtDate(st.lastSync)}）`, 'ok');
    }
    renderFilters();
    renderList();
    if (state.trashView) {
      if (state.trashError) {
        clearDetail();
        renderTrashUnavailable(state.trashError);
      } else if (state.selId && state.trash.some((x) => x.id === state.selId)) {
        selectItem(state.selId, true);
      } else {
        clearDetail();
        if (!state.trashError) showTrashHint();
      }
    } else if (state.selId) {
      const still = state.items.find((x) => x.id === state.selId);
      if (still) selectItem(state.selId, true);
      else clearDetail();
    }
    if (!trashProblem && typeof window.vault.storeSecureCache === 'function') {
      try {
        state.lastCacheWrite = window.vault.storeSecureCache();
        if (!state.lastCacheWrite || !state.lastCacheWrite.ok) {
          status('最新数据已载入；系统加密快照未保存：' + ((state.lastCacheWrite && state.lastCacheWrite.reason) || 'unknown'), 'err');
        }
      } catch (_) {
        state.lastCacheWrite = { ok: false, reason: 'exception' };
      }
    }
    return { ok: true, trashOk: !trashProblem };
  } catch (e) {
    if (state.preview) {
      try { if (window.vault.forgetSecureCache) window.vault.forgetSecureCache(); } catch (_) {}
      clearVaultView();
      status('实时读取失败，已清除系统加密快照预览：' + (e.message || e), 'err');
    } else {
      status('读取失败：' + (e.message || e), 'err');
    }
    return { ok: false, trashOk: false, error: (e && e.message) || String(e) };
  }
}

/* ---------- 左侧过滤 ---------- */
function itemsByType(t) {
  return state.items.filter((i) => i.type === t);
}
// 侧栏数字按当前搜索命中范围统计；当前点选的类型/分组不再二次缩小计数，方便看清各分组各命中多少
function countScopeItems() {
  return state.kw ? state.items.filter((i) => matches(i, state.kw)) : state.items;
}
function renderFilters() {
  const box = $('#filters');
  box.innerHTML = '';
  const counted = countScopeItems();
  const countOfType = (t) => counted.filter((i) => i.type === t).length;

  const all = el('div', 'fitem active');
  all.dataset.kind = 'all';
  all.innerHTML = `<span>全部条目</span><b>${counted.length}</b>`;
  box.appendChild(all);

  const fav = el('div', 'fitem');
  fav.dataset.kind = 'fav';
  fav.innerHTML = `<span>★ 收藏</span><b>${counted.filter((i) => i.favorite).length}</b>`;
  box.appendChild(fav);

  // 「类型」只在全库存在登录以外的条目时才出现；区块显隐不随关键词变化，搜索时只更新右侧数字
  const typesPresent = [1, 2, 3, 4].filter((t) => itemsByType(t).length);
  if (typesPresent.length > 1) {
    box.appendChild(el('div', 'fgroup', '类型'));
    typesPresent.forEach((t) => {
      const n = countOfType(t);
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
      const n = counted.filter((i) => i.folderId === f.id).length;
      // 右键菜单顺序看分组真实是否有条目，不能按搜索后的命中数判断
      const hasItems = state.items.some((i) => i.folderId === f.id);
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
          hasItems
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
    const ns = counted.filter((i) => !i.folderId).length;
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

  // 回收站独立于分组：搜索时按关键词统计，加载中/失败不显示成 0 条
  box.appendChild(el('div', 'fsep'));
  const trashHits = state.trashLoaded ? (state.kw ? state.trash.filter((i) => matches(i, state.kw)).length : state.trash.length) : null;
  const trash = el('div', 'fitem trashf');
  trash.dataset.kind = 'trash';
  trash.innerHTML = '<span>回收站</span><b>' + (trashHits === null ? (state.trashError ? '!' : '…') : trashHits) + '</b>';
  trash.title = state.trashError ? '回收站读取失败：' + state.trashError : '查看已删除的条目并恢复';
  box.appendChild(trash);

  // 分组栏空白处右键 = 新建分组
  if (!box.dataset.ctxBound) {
    box.dataset.ctxBound = '1';
    box.addEventListener('contextmenu', (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest('.fitem')) return;
      ev.preventDefault();
      showCtx(ev.clientX, ev.clientY, [{ label: '新建分组…', run: newFolder }]);
    });
    /* 拖拽中顺带清掉残留的高亮（容器只绑定一次，搜索时重绘分组不会反复叠加监听） */
    box.addEventListener('dragend', () => {
      box.querySelectorAll('.fitem.drop, .fitem.drop-after').forEach((x) => x.classList.remove('drop', 'drop-after'));
    });
  }

  box.querySelectorAll('.fitem').forEach((n) => {
    const trashEntry = n.dataset.kind === 'trash';
    n.classList.toggle(
      'active',
      state.trashView
        ? trashEntry
        : !trashEntry &&
            ((state.typeFilter === 'all' && state.folderFilter === 'all' && n.dataset.kind === 'all') ||
              (state.typeFilter === 'fav' && n.dataset.kind === 'fav') ||
              (state.typeFilter === 'type' && n.dataset.kind === 'type' && n.dataset.value === String(state.typeFilterValue)) ||
              (state.typeFilter === 'folder' && n.dataset.kind === 'folder' && n.dataset.value === state.folderFilter))
    );
    n.onclick = () => {
      if (trashEntry) {
        enterTrash();
        return;
      }
      if (state.trashView) {
        state.trashView = false;
        clearDetail();
      }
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
  if (state.trashView) {
    // 回收站固定按删除时间从新到旧展示，不受正常条目的本机排序/置顶影响
    return state.kw ? state.trash.filter((i) => matches(i, state.kw)) : state.trash.slice();
  }
  let list = baseList().slice();
  if (state.typeFilter === 'fav') list = list.filter((i) => i.favorite);
  else if (state.typeFilter === 'type') list = list.filter((i) => i.type === state.typeFilterValue);
  else if (state.typeFilter === 'folder') list = list.filter((i) => (i.folderId || '') === state.folderFilter);
  if (state.kw) list = list.filter((i) => matches(i, state.kw));
  return applyItemOrder(list);
}

function subtitle(item) {
  // 回收站列表只用非秘密字段帮助识别条目：安全笔记和仅有备注的登录条目不能把正文摘到行里
  if (state.trashView && item.deletedDate) {
    const when = '删除于 ' + fmtDate(item.deletedDate) + ' · ';
    if (item.type === 2) return when + '安全笔记';
    if (item.type === 1) {
      const u = item.login && item.login.username;
      const first = item.login && item.login.uris && item.login.uris[0] && item.login.uris[0].uri;
      return when + (u || first || '登录条目');
    }
    if (item.type === 3) return when + ((item.card && item.card.brand) || '银行卡');
    if (item.type === 4) return when + ([getPath(item, 'identity.firstName'), getPath(item, 'identity.email')].filter(Boolean).join(' · ') || '身份信息');
    // 其他/未来新增类型也不把备注正文带到回收站列表
    return when + '其他类型';
  }
  const folder = folderName(item.folderId);
  let text;
  if (item.type === 1) {
    const u = item.login && item.login.username;
    const first = item.login && item.login.uris && item.login.uris[0] && item.login.uris[0].uri;
    const note = (item.notes || '').split('\n')[0].slice(0, 46);
    text = u || first || note || folder || '登录条目';
  } else if (item.type === 3) text = (item.card && item.card.brand) || '银行卡';
  else if (item.type === 4) text = [getPath(item, 'identity.firstName'), getPath(item, 'identity.email')].filter(Boolean).join(' · ') || '身份信息';
  else text = (item.notes || '').split('\n')[0].slice(0, 46) || '安全笔记';
  return state.trashView && item.deletedDate ? '删除于 ' + fmtDate(item.deletedDate) + ' · ' + text : text;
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
  let rafId = 0;

  box.addEventListener('scroll', () => {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      renderWindow(false);
    });
  });


  box.addEventListener('click', (ev) => {
    const row = rowOf(ev);
    if (row) selectItem(row.dataset.id);
  });

  box.addEventListener('dragstart', (ev) => {
    if (state.trashView || state.preview) {
      ev.preventDefault();
      return;
    }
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
    if (state.trashView) return;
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
    if (state.trashView) {
      ev.preventDefault();
      return;
    }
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
    if (state.preview) {
      showCtx(ev.clientX, ev.clientY, [{ label: '只读快照预览：等待联网核实，期间不可复制或修改', disabled: true }]);
      return;
    }
    const row = rowOf(ev);
    if (state.trashView) {
      if (!row) {
        showCtx(ev.clientX, ev.clientY, [{ label: '刷新回收站', run: () => reload() }]);
        return;
      }
      const trashed = state.trash.find((x) => x.id === row.dataset.id);
      if (!trashed) return;
      showCtx(ev.clientX, ev.clientY, [
        { label: '恢复到密码库', disabled: !!state.restoringId, run: () => restoreTrashItem(trashed.id) },
      ]);
      return;
    }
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

const LIST_OVERSCAN = 8;
let rowH = 0;
let vRange = { start: -1, end: -1 };

function measureRowH(box) {
  const r = box.querySelector('.row');
  if (r) {
    const h = Math.round(r.getBoundingClientRect().height);
    if (h > 10) rowH = h;
  }
  return rowH || 56;
}

/* ---------- 网站 favicon：登录条目按域名取图标，取不到显示默认轻线钥匙 ---------- */
function siteHostOf(item) {
  if (!item || item.type !== 1 || state.trashView) return '';
  const uris = item.login && Array.isArray(item.login.uris) ? item.login.uris : [];
  for (let i = 0; i < uris.length; i++) {
    const entry = uris[i];
    const raw = entry && typeof entry === 'object' ? entry.uri : entry;
    let s = String(raw == null ? '' : raw).trim();
    if (!s) continue;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      // 已是带协议头的 URL
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(s)) {
      // host:port（域名含点或 localhost）按裸主机处理；其他非网页协议跳过
      const hp = /^([a-z][a-z0-9+.-]*):(\d+)(?:[\/?#]|$)/i.exec(s);
      if (hp && (hp[1].includes('.') || hp[1].toLowerCase() === 'localhost')) s = 'https://' + s;
      else continue;
    } else {
      s = 'https://' + s;
    }
    try {
      const u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      let host = u.hostname.toLowerCase();
      if (host.endsWith('.')) host = host.slice(0, -1);
      if (host) return host;
    } catch (_) {}
  }
  return '';
}

const siteIcons = new Map(); // host -> { state: 'pending' | 'ok' | 'fail', url? }
const SITE_ICON_RETRY_MS = 7000;
// 默认图标：选定的 Lucide key-round（ISC），描边继承主题色；在 24px 图标位内以 19px 显示。
const DEFAULT_LOGIN_ICON = '<svg class="ic-key" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/></svg>';

function paintRowIcon(row, url) {
  const ic = row && row.querySelector ? row.querySelector('.ic') : null;
  if (!ic || ic.querySelector('img.fav')) return;
  ic.classList.add('has-fav');
  const img = new Image();
  img.className = 'fav';
  img.alt = '';
  img.draggable = false;
  img.decoding = 'async';
  img.onerror = () => {
    // 图片解码失败：撤掉图片，把默认钥匙（或其他类型字符）亮回来，不留空白
    try { img.remove(); ic.classList.remove('has-fav'); } catch (_) {}
  };
  img.src = url;
  ic.appendChild(img);
}

function refreshHostIcons(host) {
  const rec = siteIcons.get(host);
  if (!rec || rec.state !== 'ok') return;
  const rows = document.querySelectorAll('#list .row[data-host]');
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].dataset.host === host) paintRowIcon(rows[i], rec.url);
  }
}

function requestSiteIcon(host, attempt) {
  const cur = siteIcons.get(host);
  if (!cur || cur.state !== 'pending') return;
  const fail = (retry) => {
    const now = siteIcons.get(host);
    if (!now || now.state !== 'pending') return;
    if (retry && !attempt) {
      // 服务端可能还在后台抓取（首次较慢）；静默延迟重试一次，成功会回填已渲染的行
      setTimeout(() => requestSiteIcon(host, 1), SITE_ICON_RETRY_MS);
    } else {
      siteIcons.set(host, { state: 'fail' });
    }
  };
  let p;
  try { p = window.vault.iconFor(host); } catch (_) { p = null; }
  Promise.resolve(p).then((r) => {
    const now = siteIcons.get(host);
    if (!now || now.state !== 'pending') return;
    const url = r && typeof r === 'object' ? r.url : '';
    if (typeof url === 'string' && /^data:image\//i.test(url)) {
      siteIcons.set(host, { state: 'ok', url });
      refreshHostIcons(host);
      return;
    }
    fail(!!(r && r.retry));
  }).catch(() => fail(true));
}

function ensureSiteIcon(host) {
  if (!host || siteIcons.has(host)) return;
  if (!window.vault || typeof window.vault.iconFor !== 'function') return;
  siteIcons.set(host, { state: 'pending' });
  requestSiteIcon(host, 0);
}

function hydrateSiteIcons(box) {
  const rows = box.querySelectorAll('.row[data-host]');
  for (let i = 0; i < rows.length; i++) {
    const host = rows[i].dataset.host;
    if (!host) continue;
    ensureSiteIcon(host);
    const rec = siteIcons.get(host);
    if (rec && rec.state === 'ok') paintRowIcon(rows[i], rec.url);
  }
}

function rowHtml(item) {
  const login = item.type === 1;
  const icon = login ? DEFAULT_LOGIN_ICON : item.type === 2 ? '▤' : item.type === 3 ? '▥' : item.type === 4 ? '☺' : '●';
  const trashed = state.trashView;
  const host = siteHostOf(item);
  const cls = 'row' + (item.id === state.selId ? ' active' : '') + (!trashed && item.favorite ? ' fav' : '') + (trashed ? ' trashed' : '');
  return (
    '<div class="' + cls + '" draggable="' + (trashed ? 'false' : 'true') + '" data-id="' + esc(item.id) + '"' + (host ? ' data-host="' + esc(host) + '"' : '') + '>' +
    '<div class="ic' + (login ? ' is-key' : '') + '">' + icon + '</div>' +
    '<div class="mid"><div class="t">' + esc(item.name || '(未命名)') + '</div><div class="s">' + esc(subtitle(item)) + '</div></div>' +
    (!trashed && isPinned(item.id) ? '<div class="pin">📌</div>' : '') +
    (!trashed && item.favorite ? '<div class="star">★</div>' : '') +
    '</div>'
  );
}

/* 只渲染视口内的行：上千条也只产生几十个 DOM 节点，滚动时按需补渲染 */
function renderWindow(force) {
  const box = $('#list');
  const list = currentItems();
  if (!list.length) {
    const text = state.trashView
      ? (state.trashError ? '回收站读取失败：' + state.trashError : !state.trashLoaded ? '正在读取回收站…' : state.kw ? '没有匹配的条目' : '回收站是空的')
      : '没有匹配的条目';
    box.innerHTML = '<div class="empty">' + esc(text) + '</div>';
    vRange = { start: -1, end: -1 };
    return;
  }
  const h = measureRowH(box);
  const viewH = box.clientHeight || 520;
  const visible = Math.ceil(viewH / h) + LIST_OVERSCAN * 2;
  let start = Math.max(0, Math.floor(box.scrollTop / h) - LIST_OVERSCAN);
  start = Math.min(start, Math.max(0, list.length - 1));
  let end = Math.min(list.length, start + visible);
  if (!force && start === vRange.start && end === vRange.end) return;
  vRange = { start, end };
  const top = start * h;
  const bottom = Math.max(0, (list.length - end) * h);
  box.innerHTML =
    (top ? '<div style="height:' + top + 'px"></div>' : '') +
    list.slice(start, end).map(rowHtml).join('') +
    (bottom ? '<div style="height:' + bottom + 'px"></div>' : '');
  hydrateSiteIcons(box);
}

function ensureRowVisible(id) {
  const box = $('#list');
  const list = currentItems();
  const idx = list.findIndex((x) => x.id === id);
  if (idx < 0) return;
  const h = rowH || 56;
  const viewH = box.clientHeight || 520;
  const top = idx * h;
  if (top < box.scrollTop || top + h > box.scrollTop + viewH) {
    box.scrollTop = Math.max(0, top - Math.floor(viewH / 2) + h);
    renderWindow(true);
  }
}

function renderList() {
  const box = $('#list');
  const list = currentItems();
  $('#listCount').textContent = list.length + ' 条';
  bindListEvents(box);
  vRange = { start: -1, end: -1 };
  renderWindow(true);
}

/* ---------- 右侧详情 ---------- */
function clearDetail() {
  state.selId = null;
  state.work = null;
  state.isNew = false;
  state.dirty = false;
  $('#detail').innerHTML = '<div class="empty">选择左侧条目查看全部字段</div>';
}

// 主进程空闲 / 退后台自动锁定时，除了销毁 serve 和内存凭据，还必须清掉界面已渲染的条目。
function clearVaultView() {
  clearPreviewState();
  clearTimeout(searchTimer);
  state.items = [];
  state.trash = [];
  state.trashView = false;
  state.trashLoaded = false;
  state.trashError = '';
  state.restoringId = null;
  state.folders = [];
  state.typeFilter = 'all';
  state.folderFilter = 'all';
  state.kw = '';
  state.selId = null;
  state.work = null;
  state.dirty = false;
  state.isNew = false;
  invalidateBase();
  try { siteIcons.clear(); } catch (_) {}
  document.querySelectorAll('.genpop').forEach((n) => n.remove());
  document.querySelectorAll('input[type="password"], .genpop input').forEach((i) => { i.value = ''; });
  const q = $('#q');
  if (q) q.value = '';
  const qClearBtn = $('#qClear');
  if (qClearBtn) qClearBtn.hidden = true;
  clearDetail();
  renderFilters();
  renderList();
  status('密码库已锁定，界面内容已清空。重新打开或刷新后会按需解锁。', '');
}

/* 切换条目前把未保存的修改静默写回并同步，避免“改了没保存就切走” */
function flushPending() {
  if (state.preview || state.trashView) return;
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
  const inTrash = state.trashView;
  const item = (inTrash ? state.trash : state.items).find((x) => x.id === id);
  if (!item) return;
  if (!inTrash && state.selId && state.selId !== id) flushPending();
  state.selId = id;
  state.isNew = false;
  state.work = deepCopy(item);
  state.dirty = false;
  renderList();
  // 回收站只读摘要：绝不挂可编辑表单或保存条，避免 Ctrl+S/字段事件把软删条目写回
  if (inTrash) renderTrashDetail(item);
  else renderDetail();
  if (!keepScroll) scrollDetailTop();
}

/* ---------- 回收站：只读摘要与恢复 ---------- */
function showTrashHint() {
  const box = $('#detail');
  if (!box) return;
  box.innerHTML = '<div class="empty">选择回收站中的条目查看摘要并恢复</div>';
}

function appendTrashInfo(parent, label, value, cls) {
  const r = el('div', 'metarow trashinfo' + (cls ? ' ' + cls : ''));
  r.appendChild(el('span', 'k', label));
  const text = value == null || value === '' ? '—' : String(value);
  const v = el('span', 'v', text);
  v.title = text;
  r.appendChild(v);
  parent.appendChild(r);
}

function renderTrashUnavailable(message) {
  const box = $('#detail');
  box.innerHTML = '';
  const body = el('div', 'dbody');
  const card = el('div', 'trashloaderr');
  card.setAttribute('role', 'alert');
  card.appendChild(el('div', 'trashloadtitle', '回收站读取失败'));
  card.appendChild(el('div', 'trashloadmsg', message || '未知错误'));
  const retry = el('button', 'btn with-icon');
  retry.type = 'button';
  retry.appendChild(uiIcon('refresh'));
  retry.appendChild(el('span', null, '重新读取'));
  retry.onclick = async () => {
    retry.disabled = true;
    await reload(true);
  };
  card.appendChild(retry);
  body.appendChild(card);
  box.appendChild(body);
  syncDetailScrollbar();
}

function renderTrashDetail(it) {
  const box = $('#detail');
  box.innerHTML = '';
  const body = el('div', 'dbody');
  box.appendChild(body);

  const head = el('div', 'dhead');
  head.appendChild(el('div', 'dtitle', it.name || '(未命名)'));
  if (it.type && it.type !== 1) head.appendChild(el('span', 'badge', TYPE_NAME[it.type] || '未知'));
  head.appendChild(el('span', 'badge trashbadge', '回收站'));
  body.appendChild(head);

  const notice = el('div', 'trashnotice');
  notice.appendChild(el('strong', null, '此条目在回收站中'));
  notice.appendChild(el('p', null, '恢复后即可回到密码库继续查看和编辑。当前只展示摘要，密码、验证码、安全码和备注正文不在此处显示。'));
  body.appendChild(notice);

  // 摘要只列识别条目所需的非秘密信息；完整数据留在回收站条目中，恢复后再按原有详情展示
  const summary = el('div', 'trashmeta');
  if (it.type === 1) {
    const login = it.login || {};
    appendTrashInfo(summary, '用户名', login.username || '—');
    const urls = (login.uris || []).map((u) => u && u.uri).filter(Boolean);
    appendTrashInfo(summary, '网址', urls.length === 1 ? urls[0] : urls.length > 1 ? urls[0] + '（共 ' + urls.length + ' 条）' : '—');
  } else if (it.type === 3) {
    const card = it.card || {};
    appendTrashInfo(summary, '持卡人', card.cardholderName || '—');
    appendTrashInfo(summary, '品牌', card.brand || '—');
    const digits = String(card.number || '').replace(/\s+/g, '');
    appendTrashInfo(summary, '卡号', digits ? '•••• ' + digits.slice(-4) : '—');
    appendTrashInfo(summary, '有效期', [card.expMonth, card.expYear].filter(Boolean).join(' / ') || '—');
  } else if (it.type === 4) {
    const idn = it.identity || {};
    appendTrashInfo(summary, '姓名', [idn.firstName, idn.lastName].filter(Boolean).join(' ') || '—');
    appendTrashInfo(summary, '电子邮箱', idn.email || '—');
    appendTrashInfo(summary, '公司', idn.company || '—');
  } else {
    appendTrashInfo(summary, '备注长度', String((it.notes || '').length) + ' 个字符');
  }
  if (it.type !== 2) appendTrashInfo(summary, '备注', (it.notes || '').length ? String(it.notes.length) + ' 个字符（恢复后可查看）' : '无');
  appendTrashInfo(summary, '自定义字段', (it.fields || []).length ? String(it.fields.length) + ' 个（内容已隐藏）' : '无');
  const s1 = section('条目摘要');
  s1.appendChild(summary);
  body.appendChild(s1);

  const s2 = section('元信息（只读）');
  const meta = el('div', 'trashmeta');
  const fn = folderName(it.folderId);
  appendTrashInfo(meta, '条目 ID', it.id);
  appendTrashInfo(meta, '类型', TYPE_NAME[it.type] || String(it.type));
  appendTrashInfo(meta, '删除时间', fmtDate(it.deletedDate), 'trashdate');
  appendTrashInfo(meta, '创建时间', fmtDate(it.creationDate));
  appendTrashInfo(meta, '修改时间', fmtDate(it.revisionDate));
  appendTrashInfo(meta, '所属分组', it.folderId ? (fn || '（原分组已不可用）') : '（未分组）');
  appendTrashInfo(meta, '收藏', it.favorite ? '是' : '否');
  s2.appendChild(meta);
  body.appendChild(s2);

  const bar = el('div', 'savebar trashbar');
  bar.id = 'trashBar';
  const left = el('div', 'left');
  left.appendChild(el('span', 'trashbar-hint', '回收站内只读'));
  bar.appendChild(left);
  const right = el('div', 'right');
  const btn = el('button', 'btn primary with-icon');
  btn.id = 'trashRestore';
  btn.type = 'button';
  btn.disabled = !!state.restoringId || !!state.preview;
  btn.title = state.preview ? '只读快照预览期间不能恢复；联网核实后可用' : '';
  btn.appendChild(uiIcon('restore'));
  btn.appendChild(el('span', null, state.restoringId ? '正在恢复…' : '恢复到密码库'));
  btn.onclick = () => restoreTrashItem(it.id);
  right.appendChild(btn);
  bar.appendChild(right);
  box.appendChild(bar);
  syncDetailScrollbar();
}

let trashSwitchPending = false;
async function enterTrash() {
  if (state.trashView || trashSwitchPending) return;
  if (state.isNew) {
    trashSwitchPending = true;
    let ok = false;
    try {
      ok = await dialogBox('放弃正在新建的条目？', {
        tip: '这条尚未创建的内容不会保存。',
        okLabel: '放弃并进入回收站',
        danger: true,
      });
    } finally {
      trashSwitchPending = false;
    }
    if (!ok) return;
  }
  flushPending();
  state.trashView = true;
  clearDetail();
  renderFilters();
  renderList();
  if (state.trashError) {
    renderTrashUnavailable(state.trashError);
    status('回收站读取失败：' + state.trashError, 'err');
  } else if (!state.trashLoaded) {
    showTrashHint();
    status('正在读取回收站…');
  } else {
    showTrashHint();
    status('回收站共 ' + state.trash.length + ' 条 · 选中后可恢复到密码库');
  }
}

async function restoreTrashItem(id) {
  if (previewWriteBlocked()) return;
  if (state.restoringId) return;
  if (!state.trashView) return;
  const item = state.trash.find((x) => x.id === id);
  if (!item || !item.deletedDate) return;
  state.restoringId = id;
  status('正在恢复…');
  if (state.work) renderTrashDetail(state.work);
  try {
    const t0 = Date.now();
    await window.vault.restoreItem(id);
    const msg = await autoSync('已恢复 ' + (Date.now() - t0) + ' ms');
    // 服务端已恢复：退出回收站回到正常列表，并让恢复的条目一定能被看见
    const keepKeyword = state.kw && matches(item, state.kw);
    state.trashView = false;
    state.typeFilter = 'all';
    state.folderFilter = 'all';
    clearDetail();
    if (state.kw && !keepKeyword) clearSearch(false);
    const result = await reload();
    if (state.items.some((x) => x.id === id)) {
      putItemOnTop(id);
      selectItem(id, true);
      let text = '已恢复「' + (item.name || '未命名') + '」到密码库 · ' + msg;
      let kind = /同步失败/.test(msg) ? 'err' : 'ok';
      if (result && result.trashOk === false) {
        text += '；回收站列表刷新失败：' + state.trashError;
        kind = 'err';
      }
      status(text, kind);
    } else {
      status(result && result.ok ? '恢复请求已完成，但刷新后未找到该条目，请重新同步确认' : '恢复请求已提交，但刷新列表失败，请点同步重试', 'err');
    }
  } catch (e) {
    status('恢复失败：' + (e.message || e), 'err');
  } finally {
    state.restoringId = null;
    if (state.trashView && state.work) renderTrashDetail(state.work);
  }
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
    if (o.copy) {
      const c = iconButton('copy', '复制');
      c.onclick = () => copy(input.value, label);
      holder.appendChild(c);
    }
    if (o.password) {
      const eye = iconButton('eye', '显示/隐藏');
      eye.onclick = () => {
        input.type = input.type === 'password' ? 'text' : 'password';
        eye.replaceChildren(uiIcon(input.type === 'password' ? 'eye' : 'eyeOff'));
      };
      holder.appendChild(eye);
    }
    if (o.password) {
      // 放在密码行最后一位；只有当前已有内容时才二次确认，取消不会改动原值
      const gen = iconButton('generate', '生成随机密码');
      gen.onclick = () => {
        openGenerator(gen, async (pw) => {
          if (input.value.length > 0) {
            const ok = await dialogBox('确认替换原密码？', {
              tip: '新生成的密码会替换当前已有的密码；确认后仍需点「保存」才会写入密码库。',
              okLabel: '确认替换',
              danger: true,
            });
            if (!ok) return false;
          }
          input.value = pw;
          input.type = 'text';
          setPath(state.work, path, pw);
          markDirty();
          status('已生成 ' + pw.length + ' 位密码，保存后生效', 'ok');
          return true;
        });
      };
      holder.appendChild(gen);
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
// 滚动区为经典滚动条预留宽度时，底栏右边也预留同宽，保证和卡片外沿逐像素对齐
function syncDetailScrollbar() {
  const box = $('#detail');
  const body = box && box.querySelector('.dbody');
  if (!body) return;
  const gutter = Math.max(0, body.offsetWidth - body.clientWidth);
  box.style.setProperty('--detail-scrollbar', gutter + 'px');
}

function renderDetail() {
  const it = state.work;
  if (state.preview) { renderPreviewDetail(it); return; }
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
      const del = iconButton('close', '删除网址');
      let confirmingDelete = false;
      del.onclick = async () => {
        if (confirmingDelete) return;
        confirmingDelete = true;
        const uris = it.login.uris;
        const target = uris[i];
        const ok = await dialogBox('确认删除网址？', {
          tip: '确认后将从当前条目中移除这条网址；仍需点「保存」才会写入密码库。',
          okLabel: '确认删除',
          danger: true,
        });
        confirmingDelete = false;
        if (!ok) {
          if (del.isConnected) del.focus();
          return;
        }
        // 确认框是异步的：只有原条目仍是当前草稿、原网址仍在时才删除
        if (state.work !== it) return;
        const at = uris.indexOf(target);
        if (at < 0) return;
        uris.splice(at, 1);
        markDirty();
        status('网址已删除，保存后生效');
        renderDetail();
      };
      const go = iconButton('external', '在浏览器打开');
      go.onclick = () => {
        const raw = String(inp.value || '').trim();
        try {
          // 反斜杠会被 WHATWG URL 解析器折叠成路径分隔符，容易掩盖真实主机；这里直接拒绝。
          if (/[\\\u0000-\u001f\u007f]/.test(raw)) throw new Error('characters');
          const url = new URL(raw);
          if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
          if (url.username || url.password) throw new Error('credentials');
          window.utools.shellOpenExternal(url.href);
        } catch (_) {
          status('只允许在浏览器打开不含用户名、密码的 http:// 或 https:// 网址', 'err');
        }
      };
      const cp = iconButton('copy', '复制网址');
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
    const del = iconButton('close', '删除该字段');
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
      const cp = iconButton('copy', '复制');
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
    const cp = iconButton('copy', '复制' + k);
    cp.onclick = () => copy(v, k);
    r.appendChild(cp);
    meta.appendChild(r);
  });
  s5.appendChild(meta);
  body.appendChild(s5);

  /* 底部操作条 */
  const bar = el('div', 'savebar');
  bar.id = 'saveBar';
  const left = el('div', 'left');
  const favBtn = el('button', 'btn with-icon');
  favBtn.type = 'button';
  favBtn.appendChild(uiIcon(it.favorite ? 'starFilled' : 'star'));
  favBtn.appendChild(el('span', null, it.favorite ? '取消收藏' : '收藏'));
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
  syncDetailScrollbar();
}

/* ---------- 保存 ---------- */
async function save() {
  if (previewWriteBlocked()) return;
  if (state.trashView) {
    status('回收站中的条目为只读，请先恢复到密码库', 'err');
    return;
  }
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
  if (previewWriteBlocked()) return;
  // 新建属于正常密码库，若正在看回收站则先退出只读视图
  if (state.trashView) {
    state.trashView = false;
    clearDetail();
    renderFilters();
  }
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
  if (previewWriteBlocked()) return;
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

/* ---------- 密码生成器 ---------- */
function genPassword(len, symbols) {
  const L = 'abcdefghijkmnopqrstuvwxyz';
  const U = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const D = '23456789';
  const S = '!@#$%^&*()-_=+[]{}:,.?';
  const pool = L + U + D + (symbols ? S : '');
  const n = Math.max(8, Math.min(64, len | 0));
  const buf = new Uint32Array(n + 8);
  crypto.getRandomValues(buf);
  const out = [L, U, D];
  if (symbols) out.push(S);
  const chars = out.map((set, i) => set[buf[i] % set.length]);
  for (let i = chars.length; i < n; i++) chars.push(pool[buf[i] % pool.length]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = buf[n - i] % (i + 1);
    const t = chars[i];
    chars[i] = chars[j];
    chars[j] = t;
  }
  return chars.join('').slice(0, n);
}

function openGenerator(anchorBtn, apply) {
  const old = document.querySelector('.genpop');
  if (old) old.remove();
  const pop = el('div', 'genpop');
  const r1 = el('div', 'genrow');
  r1.appendChild(el('label', null, '长度'));
  const len = el('input');
  len.type = 'range';
  len.min = '8';
  len.max = '64';
  len.value = '20';
  const lenT = el('span', 'gent', '20');
  r1.appendChild(len);
  r1.appendChild(lenT);
  const r2 = el('div', 'genrow');
  const sym = el('input');
  sym.type = 'checkbox';
  sym.checked = true;
  r2.appendChild(sym);
  r2.appendChild(el('span', null, '包含符号 !@#$…'));
  const r3 = el('div', 'genrow');
  const prev = el('input', 'grow genprev');
  prev.readOnly = true;
  r3.appendChild(prev);
  const refresh = iconButton('refresh', '重新生成密码');
  r3.appendChild(refresh);
  const r4 = el('div', 'genrow genacts');
  const cancel = el('button', 'btn', '取消');
  const use = el('button', 'btn primary', '使用');
  r4.appendChild(cancel);
  r4.appendChild(use);
  [r1, r2, r3, r4].forEach((n) => pop.appendChild(n));

  const gen = () => {
    prev.value = genPassword(parseInt(len.value, 10) || 20, sym.checked);
  };
  len.oninput = () => {
    lenT.textContent = len.value;
    gen();
  };
  sym.onchange = gen;
  refresh.onclick = gen;
  gen();

  const closeOnOut = (ev) => {
    // 替换确认框也挂载在 body 上，它打开时不能把生成器当成「点到外面」关掉
    if (document.querySelector('.mask')) return;
    if (!pop.contains(ev.target)) closePop();
  };
  function closePop() {
    pop.remove();
    document.removeEventListener('mousedown', closeOnOut, true);
  }
  cancel.onclick = () => closePop();
  let applying = false;
  use.onclick = async () => {
    if (applying) return;
    applying = true;
    use.disabled = true;
    try {
      const applied = await apply(prev.value);
      if (applied === false) {
        prev.focus();
        prev.select();
      } else closePop();
    } finally {
      applying = false;
      use.disabled = false;
    }
  };
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closePop();
      anchorBtn.focus();
    }
  });
  document.body.appendChild(pop);

  const r = anchorBtn.getBoundingClientRect();
  const box = pop.getBoundingClientRect();
  const above = r.top - box.height - 6;
  const below = r.bottom + 6;
  pop.style.left = Math.max(12, Math.min(window.innerWidth - box.width - 12, r.right - box.width)) + 'px';
  pop.style.top = Math.max(8, below + box.height <= window.innerHeight - 8 ? below : above) + 'px';
  prev.focus();
  prev.select();
  setTimeout(() => document.addEventListener('mousedown', closeOnOut, true), 0);
}

/* ---------- 事件 ---------- */
let searchTimer = null;
const qInput = $('#q');
const qClear = $('#qClear');
// 搜索框有内容时才显示右侧的清除按钮
function syncSearchClear() {
  if (qClear) qClear.hidden = !qInput.value;
}
// 关键词变化的统一入口：中间列表与左侧各分组计数一起刷新
function applySearch(kw) {
  clearTimeout(searchTimer);
  state.kw = kw;
  renderFilters();
  renderList();
}
// 清除按钮与 Esc 共用：同时清掉输入值和待执行的防抖搜索，并回到搜索框
function clearSearch(refocus) {
  qInput.value = '';
  syncSearchClear();
  applySearch('');
  if (refocus) qInput.focus();
}
qInput.addEventListener('input', (e) => {
  syncSearchClear();
  clearTimeout(searchTimer);
  const v = e.target.value.trim();
  searchTimer = setTimeout(() => applySearch(v), 120);
});
if (qClear) {
  // 按下时不让输入框失焦，点完继续打字
  qClear.addEventListener('mousedown', (e) => e.preventDefault());
  qClear.onclick = () => clearSearch(true);
}
qInput.addEventListener('keydown', (e) => {
  const list = currentItems();
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!list.length) return;
    let idx = list.findIndex((r) => r.id === state.selId);
    let next = e.key === 'ArrowDown' ? idx + 1 : idx - 1;
    if (idx < 0) next = e.key === 'ArrowDown' ? 0 : list.length - 1;
    if (next < 0) next = list.length - 1;
    if (next >= list.length) next = 0;
    selectItem(list[next].id);
    ensureRowVisible(list[next].id);
  } else if (e.key === 'Enter') {
    if (list.length) {
      const target = state.selId ? list.find((x) => x.id === state.selId) : list[0];
      if (target) selectItem(target.id);
    }
  } else if (e.key === 'Escape' && !e.isComposing) {
    e.preventDefault();
    e.stopPropagation();
    clearSearch(true);
  }
});
const btnSync = $('#btnSync');
btnSync.insertBefore(uiIcon('refresh'), btnSync.firstChild);
btnSync.setAttribute('aria-label', '从服务端同步');
btnSync.onclick = async () => {
  if (previewWriteBlocked()) return;
  status('正在同步…');
  const t0 = Date.now();
  try {
    await window.vault.sync();
    const result = await reload();
    const cost = Date.now() - t0;
    if (!result || !result.ok) {
      status(`同步完成 ${cost} ms，但刷新列表失败：${(result && result.error) || '未知错误'}`, 'err');
    } else if (result.trashOk === false) {
      status(`同步完成 ${cost} ms，但回收站读取失败：${state.trashError}`, 'err');
    } else {
      status(`同步完成 ${cost} ms`, 'ok');
    }
  } catch (e) {
    status('同步失败：' + (e.message || e), 'err');
  }
};
$('#btnNew').onclick = createNew;
const btnCfg = $('#btnCfg');
if (btnCfg) {
  btnCfg.insertBefore(uiIcon('settings'), btnCfg.firstChild);
  btnCfg.setAttribute('aria-label', '设置');
  btnCfg.onclick = () => openSettings(false);
}
document.addEventListener('keydown', (e) => {
  // 焦点在详情、列表或按钮上时也能用 Esc 清空搜索并回到输入框；设置/确认弹窗自己处理 Esc
  if ((e.key === 'Escape' || e.key === 'Esc') && !e.isComposing) {
    if (document.querySelector('.mask')) return;
    if (!qInput.value && !state.kw) return;
    e.preventDefault();
    clearSearch(true);
    return;
  }
  const mod = e.ctrlKey || e.metaKey;
  const k = (e.key || '').toLowerCase();
  if (mod && k === 's') {
    e.preventDefault();
    save();
    return;
  }
  if (mod && k === 'n') {
    e.preventDefault();
    createNew();
    return;
  }
  if (mod && k === 'f') {
    e.preventDefault();
    focusSearch();
    return;
  }
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    const list = currentItems();
    if (!list.length) return;
    let idx = list.findIndex((r) => r.id === state.selId);
    let next = e.key === 'ArrowDown' ? idx + 1 : idx - 1;
    if (idx < 0) next = 0;
    if (next < 0) next = list.length - 1;
    if (next >= list.length) next = 0;
    selectItem(list[next].id);
    ensureRowVisible(list[next].id);
  }
});

window.__vaultUI = { openSettings, reload };
window.addEventListener('resize', syncDetailScrollbar);

// 每次进入插件都把焦点放回搜索框；带文本进入时直接当关键词搜
try {
  if (window.utools && window.utools.onPluginEnter) {
    // uTools 进入插件时会把「唤起用的关键字」当 payload 传进来（点卡片打开就是插件名），
    // 那不是用户想搜的词，直接忽略，避免搜索框莫名出现插件名或唤起词
    const SELF_WORDS = ['bitwarden密码库', 'bitwarden 密码库助手（第三方）', '密码库助手', '密码库', 'bwv', 'mima', 'bitwarden', 'vault'];
    window.utools.onPluginEnter(({ code, type, payload }) => {
      // 「添加密码」命令：直接给一张空表单，省一次点击（焦点交给表单第一个输入框，不要再抢回搜索框）
      if (code === 'add') {
        createNew();
        return;
      }
      // 「生成密码」命令：生成一条 20 位随机密码，直接进剪贴板
      if (code === 'gen') {
        const pw = genPassword(20, true);
        try {
          if (window.utools && window.utools.copyText) window.utools.copyText(pw);
          else if (navigator.clipboard) navigator.clipboard.writeText(pw);
        } catch (_) {}
        status('已生成 20 位随机密码并复制到剪贴板', 'ok');
        focusSearch();
        return;
      }
      focusSearch();
      const p = String(payload || '').trim();
      if (type === 'text' && p && !SELF_WORDS.includes(p.toLowerCase())) {
        const q = $('#q');
        if (q) { q.value = p; syncSearchClear(); applySearch(p); }
      }
    });
  }
} catch (_) {}

try {
  if (window.vault && window.vault.onLock) window.vault.onLock(clearVaultView);
} catch (_) {}

boot();
