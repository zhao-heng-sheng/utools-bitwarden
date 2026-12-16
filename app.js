// app.js — 主界面：缓存、过滤、列表、详情、保存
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
    status('先到设置里指定 bw.exe 的位置', 'err');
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

function rowHtml(item) {
  const icon = item.type === 2 ? '▤' : item.type === 3 ? '▥' : item.type === 4 ? '☺' : '●';
  const cls = 'row' + (item.id === state.selId ? ' active' : '') + (item.favorite ? ' fav' : '');
  return (
    '<div class="' + cls + '" draggable="true" data-id="' + esc(item.id) + '">' +
    '<div class="ic">' + icon + '</div>' +
    '<div class="mid"><div class="t">' + esc(item.name || '(未命名)') + '</div><div class="s">' + esc(subtitle(item)) + '</div></div>' +
    (isPinned(item.id) ? '<div class="pin">📌</div>' : '') +
    (item.favorite ? '<div class="star">★</div>' : '') +
    '</div>'
  );
}

/* 只渲染视口内的行：上千条也只产生几十个 DOM 节点，滚动时按需补渲染 */
function renderWindow(force) {
  const box = $('#list');
  const list = currentItems();
  if (!list.length) {
    box.innerHTML = '<div class="empty">没有匹配的条目</div>';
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
      const gen = el('button', 'mini', '⚙');
      gen.title = '生成随机密码';
      gen.onclick = () => {
        openGenerator(gen, (pw) => {
          input.value = pw;
          input.type = 'text';
          setPath(state.work, path, pw);
          markDirty();
          status('已生成 ' + pw.length + ' 位密码，保存后生效', 'ok');
        });
      };
      holder.appendChild(gen);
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
  const refresh = el('button', 'mini', '↻');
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

  cancel.onclick = () => pop.remove();
  use.onclick = () => {
    apply(prev.value);
    pop.remove();
  };
  document.body.appendChild(pop);

  const r = anchorBtn.getBoundingClientRect();
  pop.style.left = Math.max(12, Math.min(window.innerWidth - 320, r.left - 210)) + 'px';
  pop.style.top = Math.min(window.innerHeight - 190, r.bottom + 6) + 'px';
  prev.focus();
  prev.select();
  const closeOnOut = (ev) => {
    if (!pop.contains(ev.target)) {
      pop.remove();
      document.removeEventListener('mousedown', closeOnOut, true);
    }
  };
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
qInput.addEventListener('input', (e) => {
  syncSearchClear();
  clearTimeout(searchTimer);
  const v = e.target.value.trim();
  searchTimer = setTimeout(() => {
    state.kw = v;
    renderList();
  }, 120);
});
if (qClear) {
  // 按下时不让输入框失焦，点完继续打字
  qClear.addEventListener('mousedown', (e) => e.preventDefault());
  qClear.onclick = () => {
    qInput.value = '';
    syncSearchClear();
    clearTimeout(searchTimer);
    state.kw = '';
    renderList();
    qInput.focus();
  };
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
  } else if (e.key === 'Escape') {
    e.target.value = '';
    syncSearchClear();
    state.kw = '';
    renderList();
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

// 每次进入插件都把焦点放回搜索框；带文本进入时直接当关键词搜
try {
  if (window.utools && window.utools.onPluginEnter) {
    // uTools 进入插件时会把「唤起用的关键字」当 payload 传进来（点卡片打开就是插件名），
    // 那不是用户想搜的词，直接忽略，避免搜索框莫名出现「bitwarden密码库」
    const SELF_WORDS = ['bitwarden密码库', '密码库', 'bwv', 'mima', 'bitwarden', 'vault'];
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
        if (q) { q.value = p; syncSearchClear(); renderList(); }
      }
    });
  }
} catch (_) {}

boot();
