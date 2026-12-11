// settings.js — 设置 / 首次运行向导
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

  const cliCard = el('div', 'cfgstep' + (s.cliExists ? ' done' : ''));
  cliCard.appendChild(el('div', 'cfgstep-t', s.cliExists ? '① Bitwarden CLI 已就绪' : '① 指定 Bitwarden CLI'));
  const cliNote = el(
    'div',
    'cfgtip',
    s.cliExists
      ? '当前使用：' + s.resolvedCli
      : '本插件不下载、不执行任何程序。请先从 Bitwarden 官方发布页下载 CLI，解压后用下面按钮选中 bw.exe。'
  );
  const cliBtns = el('div', 'cfgfle');
  const pickBtn = el('button', 'btn primary', '选择 bw.exe');
  const dlBtn = el('button', 'btn', '打开官方下载页');
  cliBtns.appendChild(pickBtn);
  cliBtns.appendChild(dlBtn);
  cliCard.appendChild(cliBtns);
  cliCard.appendChild(cliNote);
  dlg.appendChild(cliCard);

  dlBtn.onclick = () => window.vault.openDownload();

  pickBtn.onclick = async () => {
    const r = await window.vault.chooseCli();
    if (!r || r.canceled) return;
    if (r.ok) {
      cliCard.classList.add('done');
      cliI.value = r.path;
      cliNote.textContent = '已选用 bw ' + r.version + '：' + r.path;
      const tip = cliField.querySelector('.cfgtip');
      if (tip) tip.textContent = '已找到：' + r.path;
    } else {
      cliNote.textContent = '没选中可用的 bw.exe：' + (r.message || '');
    }
  };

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
  remRow.appendChild(el('span', null, '在本机记住主密码与 API Key（用系统钥匙串 / DPAPI 加密后写入 ~/.utools-vault/settings.json，不保存明文）'));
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

  if (!s.secretsEncrypted) {
    const warn = el('div', 'cfgtip', '注意：当前系统加密不可用，凭据只能以明文存在本机 settings.json 里，请勿在不信任的电脑上勾选。');
    warn.style.color = 'var(--danger)';
    dlg.appendChild(warn);
  }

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

