// settings.js — 设置 / 首次运行向导
/* ---------- 设置 / 首次运行向导 ---------- */
function openSettings(firstRun) {
  const s = window.vault.settings();
  const initialTheme = s.theme || 'system';
  const mask = el('div', 'mask');
  const dlg = el('div', 'dialog cfg');
  dlg.setAttribute('role', 'dialog');
  dlg.setAttribute('aria-modal', 'true');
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
    i.autocomplete = type === 'password' ? 'current-password' : 'off';
    return i;
  };
  const fmtTime = (v) => {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? String(v || '未知') : d.toLocaleString('zh-CN', { hour12: false });
  };

  // ① CLI：启动时自动识别并验签绑定本机 bw.exe；手动选择保留为兜底/更换位置
  let cliOk = !!s.cliExists;
  const cliCard = el('div', 'cfgstep' + (cliOk ? ' done' : ''));
  const cliTitle = el('div', 'cfgstep-t');
  cliTitle.textContent = cliOk ? '① 本机 Bitwarden CLI 已自动识别' : '① 尚未识别到 Bitwarden CLI';
  cliCard.appendChild(cliTitle);
  const cliNote = el(
    'div',
    'cfgtip',
    cliOk
      ? '已自动发现并校验：' + s.resolvedCli + '。插件绑定文件 SHA-256；更换安装位置时可在下方手动选择。'
      : '未在本机 PATH 与常见安装目录发现通过 Bitwarden 签名校验的 bw.exe。请从 Bitwarden 发布页下载 CLI 后重试，或在下方手动选中 bw.exe；插件不下载、不执行未验签程序。'
  );
  const cliBtns = el('div', 'cfgfle');
  const pickBtn = el('button', 'btn primary', cliOk ? '重新选择 bw.exe' : '选择 bw.exe');
  const dlBtn = el('button', 'btn', '打开 Bitwarden CLI 下载页');
  cliBtns.appendChild(pickBtn);
  cliBtns.appendChild(dlBtn);
  cliCard.appendChild(cliBtns);
  cliCard.appendChild(cliNote);
  dlg.appendChild(cliCard);

  dlBtn.onclick = () => window.vault.openDownload();
  pickBtn.onclick = async () => {
    pickBtn.disabled = true;
    try {
      const r = await window.vault.chooseCli();
      if (!r || r.canceled) return;
      if (r.ok) {
        cliOk = true;
        cliCard.classList.add('done');
        cliTitle.textContent = '① 本机 Bitwarden CLI 已自动识别';
        cliNote.textContent = '已选用 bw ' + r.version + '（签名发布者：' + (r.signer || '已验证') + '）：' + r.path;
        pickBtn.textContent = '重新选择 bw.exe';
      } else {
        cliNote.textContent = '没选中可用的 bw.exe：' + (r.message || '验证失败');
      }
    } finally {
      pickBtn.disabled = false;
    }
  };

  const urlI = field('服务端地址', inp('https://vault.example.com', s.serverUrl), 'Vaultwarden / Bitwarden 服务器地址，末尾不要带 /');
  const emailI = field('邮箱', inp('you@example.com', s.email), '登录这个密码库用的邮箱');
  const pwdI = field(
    '主密码',
    inp(s.masterPersisted ? '已加密保存，留空表示不修改' : '仅用于本次会话，不写入磁盘', '', 'password'),
    s.masterPersisted
      ? '本机已通过系统安全存储保存主密码；留空表示继续使用。'
      : '主密码不会上传，只用于调用 bw unlock；未勾选安全保存时仅在本次进程内保留。'
  );

  // ② 本机凭据：只有系统安全存储可用且用户明确勾选时才落盘，不存在明文回退
  const encAvailable = !!s.encryptionAvailable;
  const rememberI = el('input');
  rememberI.type = 'checkbox';
  rememberI.checked = encAvailable && !!s.rememberPassword;
  rememberI.disabled = !encAvailable;
  const remRow = el('div', 'cfgrow inline');
  remRow.appendChild(rememberI);
  remRow.appendChild(
    el(
      'span',
      null,
      encAvailable
        ? '在本机记住主密码与 API Key（仅通过系统安全存储 safeStorage / DPAPI 加密后写入 settings.json；不勾选则只保留在本次会话内存中）'
        : '当前系统安全存储不可用：主密码与 API Key 只保留在本次会话进程内，不写入磁盘；关闭或退出后需要重新输入。'
    )
  );
  dlg.appendChild(remRow);
  if (!encAvailable) {
    const warn = el('div', 'cfgtip', '加密落盘不可用，已禁用“记住凭据”。这是保护行为，不会以明文保存。');
    warn.style.color = 'var(--danger)';
    dlg.appendChild(warn);
  } else {
    const state = el(
      'div',
      'cfgtip',
      '当前状态：' + (s.masterPersisted ? '主密码已加密保存' : '主密码未落盘') + '；' + (s.apiKeyPersisted ? 'API Key 已加密保存' : 'API Key 未落盘') + '。'
    );
    dlg.appendChild(state);
  }

  // ③ CA：启动时自动识别插件自有目录中的本机 CA；手动选择仍先展示指纹，确认后才导入“当前用户”根证书库
  const caCard = el('div', 'cfgstep');
  caCard.appendChild(el('div', 'cfgstep-t', '③ CA 证书（自动识别，可选）'));
  const caStatus = el('div', 'cfgtip');
  const caDetail = el('div', 'ca-detail');
  const caBtns = el('div', 'cfgfle');
  const chooseCaBtn = el('button', 'btn', '手动选择证书文件…');
  const trustCaBtn = el('button', 'btn primary', '确认导入当前用户根证书');
  trustCaBtn.disabled = true;
  caBtns.appendChild(chooseCaBtn);
  caBtns.appendChild(trustCaBtn);
  caCard.appendChild(caStatus);
  caCard.appendChild(caDetail);
  caCard.appendChild(caBtns);
  caCard.appendChild(
    el(
      'div',
      'cfgtip',
      '启动时会自动识别本机插件目录内已有的有效 CA（PEM / CRT / CER，最大 128 KB）并用于 CLI 与图标请求，不会修改系统根证书库。下方手动选择后可核对指纹，确认导入才会把该 CA 写入当前 Windows 用户的“受信任的根证书颁发机构”；未确认的选择不会生效。'
    )
  );
  dlg.appendChild(caCard);

  let caBusy = false;
  let pendingCa = null;
  let currentCaInfo = s.caInfo;
  let currentCaExists = !!s.caExists;
  let currentCaPath = s.caPath;
  const renderCa = () => {
    caDetail.textContent = '';
    if (pendingCa) {
      const lines = [
        ['待确认文件', pendingCa.sourceName],
        ['Subject', pendingCa.subject],
        ['Issuer', pendingCa.issuer],
        ['有效期', fmtTime(pendingCa.validFrom) + ' 至 ' + fmtTime(pendingCa.validTo)],
        ['SHA-256 指纹', pendingCa.fingerprintSha256],
        ['Serial', pendingCa.serialNumber || '—'],
      ];
      lines.forEach(([k, v]) => {
        const row = el('div', 'ca-kv');
        const key = el('span', 'ca-k', k + '：');
        const val = el('span', 'ca-val', v);
        row.appendChild(key);
        row.appendChild(val);
        caDetail.appendChild(row);
      });
      caDetail.classList.add('pending');
    } else if (currentCaExists && currentCaInfo) {
      caDetail.classList.remove('pending');
      [
        ['当前配置', currentCaInfo.sourceName || 'CA 证书'],
        ['Subject', currentCaInfo.subject],
        ['有效期', fmtTime(currentCaInfo.validFrom) + ' 至 ' + fmtTime(currentCaInfo.validTo)],
        ['SHA-256 指纹', currentCaInfo.fingerprintSha256],
      ].forEach(([k, v]) => {
        const row = el('div', 'ca-kv');
        row.appendChild(el('span', 'ca-k', k + '：'));
        row.appendChild(el('span', 'ca-val', v));
        caDetail.appendChild(row);
      });
    } else {
      caDetail.classList.remove('pending');
      if (currentCaExists) caDetail.appendChild(el('div', 'cfgtip', '当前配置的 CA 文件无法解析，请手动重新选择证书。'));
      else caDetail.appendChild(el('div', 'cfgtip', '未自动识别到本机 CA。使用自建 HTTPS 服务且需要自定义根证书时再手动选择。'));
    }
  };
  caStatus.textContent = currentCaExists && currentCaInfo
    ? '当前已配置 CA：' + (currentCaInfo.sourceName || currentCaPath)
    : currentCaExists
      ? '当前 CA 路径存在，但无法读取 / 解析为有效 CA 证书'
      : '未识别到本机 CA（使用系统信任的证书时无需设置）';
  renderCa();
  trustCaBtn.disabled = !pendingCa || caBusy;
  chooseCaBtn.disabled = caBusy;

  chooseCaBtn.onclick = async () => {
    if (caBusy) return;
    caBusy = true;
    chooseCaBtn.disabled = true;
    trustCaBtn.disabled = true;
    try {
      const r = await window.vault.chooseCa();
      if (!r || r.canceled) {
        pendingCa = null;
        caStatus.textContent = currentCaExists && currentCaInfo
          ? '当前已配置 CA：' + (currentCaInfo.sourceName || currentCaPath)
          : '未识别到本机 CA（使用系统信任的证书时无需设置）';
        renderCa();
        return;
      }
      if (!r.ok) {
        pendingCa = null;
        caStatus.textContent = '选择证书失败：' + (r.message || '无法解析证书');
        renderCa();
        return;
      }
      pendingCa = r;
      caStatus.textContent = '已选择证书文件，尚未导入。请仔细核对指纹与有效期，再点击「确认导入当前用户根证书」。';
      renderCa();
    } finally {
      caBusy = false;
      chooseCaBtn.disabled = false;
      trustCaBtn.disabled = !pendingCa;
    }
  };

  trustCaBtn.onclick = async () => {
    if (caBusy || !pendingCa) return;
    caBusy = true;
    chooseCaBtn.disabled = true;
    trustCaBtn.disabled = true;
    const oldText = trustCaBtn.textContent;
    trustCaBtn.textContent = '导入中…';
    caStatus.textContent = '正在导入当前 Windows 用户的根证书存储，请稍候…';
    try {
      const r = await window.vault.trustCa();
      pendingCa = null;
      trustCaBtn.textContent = oldText;
      if (r && r.ok) {
        currentCaExists = true;
        currentCaInfo = r.cert || currentCaInfo;
        caStatus.textContent = (r.message || '已导入当前用户根证书') + '。下次连接将使用这份 CA。';
        renderCa();
      } else {
        caStatus.textContent = '导入失败：' + ((r && r.message) || '未知错误');
        renderCa();
      }
    } catch (e) {
      pendingCa = null;
      trustCaBtn.textContent = oldText;
      caStatus.textContent = '导入失败：' + (e.message || String(e));
      renderCa();
    } finally {
      caBusy = false;
      chooseCaBtn.disabled = false;
      trustCaBtn.disabled = !pendingCa;
    }
  };

  // ④ 外观
  const themeSel = el('select', 'grow');
  [['system', '跟随系统'], ['light', '浅色（亮）'], ['dark', '深色（暗）']].forEach(([v, t]) => {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = t;
    if (initialTheme === v) o.selected = true;
    themeSel.appendChild(o);
  });
  themeSel.onchange = () => applyTheme(themeSel.value);
  field('主题', themeSel, '默认跟随系统外观，也可以强制浅色或深色');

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

  let saved = false;
  const close = () => {
    if (!saved) applyTheme(initialTheme);
    mask.remove();
  };
  cancel.onclick = close;
  mask.onclick = (e) => { if (e.target === mask && !firstRun) close(); };
  mask.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    if (e.key === 'Escape' && !firstRun) close();
    else if (e.key === 'Escape' && firstRun) close();
  });

  const showMsg = (cls, text) => {
    msg.className = 'cfgmsg' + (cls ? ' ' + cls : '');
    msg.textContent = text;
  };

  ok.onclick = async () => {
    if (ok.disabled) return;
    const serverUrl = urlI.value.trim().replace(/\/+$/, '');
    const email = emailI.value.trim();
    const theme = themeSel.value || 'system';
    const remember = encAvailable && !!rememberI.checked;
    const pwd = pwdI.value;
    if (!serverUrl || !email) return showMsg('err', '服务端地址和邮箱都要填。');
    if (!/^https?:\/\//i.test(serverUrl)) return showMsg('err', '服务端地址需要以 http:// 或 https:// 开头。');
    if (!cliOk) return showMsg('err', '尚未识别到可用 bw.exe，请先手动选择本地 Bitwarden CLI。');
    if (!pwd && !(remember && s.masterPersisted)) {
      return showMsg('err', '请输入主密码（临时会话不会自动保存；只有已加密保存并勾选记住时才能留空）。');
    }
    const patch = { serverUrl, email, rememberPassword: remember, theme };
    if (pwd) patch.masterPassword = pwd;
    ok.disabled = true;
    showMsg('', '正在保存设置并测试连接…');
    try {
      window.vault.saveSettings(patch);
      saved = true;
      const r = await window.vault.test();
      if (r.ok) {
        showMsg('ok', '连接成功（' + r.ms + ' ms）' + (r.status && r.status.userEmail ? '，账号 ' + r.status.userEmail : ''));
        setTimeout(async () => { close(); await reload(true); focusSearch(); }, 600);
      } else {
        saved = false;
        ok.disabled = false;
        showMsg('err', '连接失败：' + (r.message || '未知错误'));
      }
    } catch (e) {
      saved = false;
      ok.disabled = false;
      showMsg('err', '保存或测试失败：' + (e.message || String(e)));
    }
  };
  setTimeout(() => (firstRun && !cliOk ? pickBtn : urlI).focus(), 0);
}
