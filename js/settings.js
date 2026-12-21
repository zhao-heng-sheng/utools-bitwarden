// settings.js — 设置 / 首次运行向导
/* ---------- 设置 / 首次运行向导 ---------- */
function openSettings(firstRun) {
  const s = window.vault.settings();
  const cliLabel = s.cliLabel || 'bw';
  const cliVerify = s.cliVerify || '原生格式、版本与文件完整性';
  const cliPublisherVerified = s.cliPublisherVerified !== false;
  const credProtection = s.credentialProtection || '系统安全存储 safeStorage';
  const caSystemStore = s.caSystemStore === true;
  const caLocalOnly = '仅对本插件生效，不修改系统信任库';
  const caConfirmLabel = caSystemStore ? '确认导入当前用户根证书' : '确认使用插件托管 CA';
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

  // ① CLI：自动识别期间持续轮询只读状态；手动选择仅在自动识别失败或更换位置时使用
  let cliOk = !!s.cliExists;
  let cliBusy = false;
  let cliManualNotice = '';
  let autoWatchTimer = null;
  let autoKickPending = false;
  let autoKickRequested = false;
  let closed = false;
  const cliCard = el('div', 'cfgstep' + (cliOk ? ' done' : ''));
  const cliTitle = el('div', 'cfgstep-t');
  const cliSpin = el('span', 'cfgspin');
  cliSpin.hidden = true;
  cliSpin.setAttribute('aria-hidden', 'true');
  const cliTitleText = el('span');
  cliTitle.appendChild(cliSpin);
  cliTitle.appendChild(cliTitleText);
  cliCard.appendChild(cliTitle);
  const cliNote = el(
    'div',
    'cfgtip',
    cliOk
      ? '已选用并校验：' + (s.platform === 'linux' ? s.resolvedCli + '。插件绑定文件 SHA-256；需要更换版本或位置时请重新手动选择。' : s.resolvedCli + '。插件绑定文件 SHA-256；更换安装位置时可在下方手动选择。')
      : (s.platform === 'linux'
        ? '未发现已绑定的原生 bw。Linux 不自动扫描 PATH 中的程序；请从 Bitwarden 发布页下载官方 CLI，点击下方按钮手动选择原生 ELF 文件，通过格式、版本与哈希绑定后使用（Linux 无统一发行者签名校验）。插件不下载二进制。'
        : '未发现可用 Bitwarden CLI（' + cliLabel + '）。请从发布页安装或重新自动识别，或在下方手动选择原生可执行文件；只有通过' + cliVerify + '后才绑定。插件不下载、不执行候选程序。')
  );
  cliNote.setAttribute('aria-live', 'polite');
  const cliBtns = el('div', 'cfgfle');
  const pickBtn = el('button', 'btn primary', cliOk ? '重新选择 ' + cliLabel : '选择 ' + cliLabel);
  const retryBtn = el('button', 'btn', '重新自动识别');
  retryBtn.hidden = true;
  const dlBtn = el('button', 'btn', '打开 Bitwarden CLI 下载页');
  cliBtns.appendChild(pickBtn);
  cliBtns.appendChild(retryBtn);
  cliBtns.appendChild(dlBtn);
  cliCard.appendChild(cliBtns);
  cliCard.appendChild(cliNote);
  dlg.appendChild(cliCard);

  const setCliMode = (mode, title, note) => {
    cliCard.classList.remove('working', 'done', 'error');
    if (mode) cliCard.classList.add(mode);
    cliSpin.hidden = mode !== 'working';
    cliTitleText.textContent = title;
    cliNote.textContent = note;
  };
  const elapsedText = (a) => {
    if (!a || !a.running) return '';
    const ms = Math.max(0, Date.now() - (Number(a.startedAt) || Date.now()));
    return ' · 已识别 ' + (ms < 10000 ? (ms / 1000).toFixed(1) : String(Math.round(ms / 1000))) + ' 秒';
  };
  const statusReader = () => {
    if (typeof window.vault.autoConfigureStatus !== 'function') return null;
    try { return window.vault.autoConfigureStatus(); } catch (_) { return null; }
  };
  const restoreCliFromSettings = () => {
    const fresh = window.vault.settings();
    cliOk = !!fresh.cliExists;
    pickBtn.disabled = false;
    retryBtn.disabled = false;
    if (cliOk) {
      pickBtn.textContent = '重新选择 ' + cliLabel;
      retryBtn.hidden = true;
      setCliMode(
        'done',
        '① 本机 Bitwarden CLI 已通过校验',
        '已保留当前绑定：' + (fresh.resolvedCli || '当前 CLI') + '。更换安装位置时可再次手动选择。'
      );
    } else {
      pickBtn.textContent = '选择 ' + cliLabel;
      retryBtn.hidden = false;
      setCliMode('', '① 尚未识别到 Bitwarden CLI', '未识别到可用的 ' + cliLabel + '。可从发布页安装后点「重新自动识别」，或在下方手动选择。');
    }
  };

  dlBtn.onclick = () => window.vault.openDownload();
  pickBtn.onclick = async () => {
    if (cliBusy) return;
    cliBusy = true;
    cliManualNotice = '';
    pickBtn.disabled = true;
    retryBtn.hidden = true;
    setCliMode(
      'working',
      '① 正在校验所选的 Bitwarden CLI…',
      '正在核对所选文件的' + cliVerify + '。只有通过核验后才会运行 --version 并绑定路径与 SHA-256。'
    );
    let r = null;
    try {
      r = await window.vault.chooseCli();
      if (r && r.ok) {
        cliOk = true;
        pickBtn.textContent = '重新选择 ' + cliLabel;
        setCliMode(
          'done',
          '① 本机 Bitwarden CLI 已通过校验',
          '已选用 ' + cliLabel + ' ' + r.version + '（' + (r.publisherVerified && cliPublisherVerified
            ? (s.platform === 'darwin' ? 'Developer ID 签名发布者：' : 'Authenticode 签名发布者：') + (r.signer || 'Bitwarden')
            : 'Linux 原生 ELF；未验证厂家签名，已完成格式与版本检查') + '）：' + r.path + '。插件绑定所选文件的 SHA-256。'
        );
        return;
      }
      if (r && !r.canceled) {
        cliOk = !!window.vault.settings().cliExists;
        if (cliOk) {
          cliManualNotice = '所选文件未通过校验：' + (r.message || '验证失败') + '。已保留原来通过校验的 CLI。';
          setCliMode('error', '① 所选文件未通过校验', cliManualNotice);
        } else {
          cliManualNotice = '所选文件未通过校验：' + (r.message || '验证失败');
          setCliMode('error', '① 所选文件未通过校验', cliManualNotice + '。请重新自动识别或换一个有效的原生 ' + cliLabel + '。');
        }
      }
    } catch (e) {
      cliOk = !!window.vault.settings().cliExists;
      cliManualNotice = '校验 CLI 时出错：' + ((e && e.message) || String(e));
      setCliMode('error', cliOk ? '① CLI 校验未完成，保留原绑定' : '① CLI 校验失败', cliManualNotice);
    } finally {
      cliBusy = false;
      pickBtn.disabled = false;
      if (r && r.canceled) {
        // 取消文件选择不等于校验进行中：恢复取消前的绑定，不能把旧快照当作“已选文件”。
        cliManualNotice = '';
        const a = statusReader();
        if (a && a.phase !== 'idle') {
          applyAutoSnapshot(a);
          if (a.running) startAutoWatch();
          else stopAutoWatch();
        } else restoreCliFromSettings();
      } else if (!cliOk) {
        retryBtn.hidden = false;
        retryBtn.disabled = false;
      } else {
        retryBtn.hidden = true;
      }
    }
  };
  retryBtn.onclick = () => {
    if (cliBusy || typeof window.vault.autoConfigure !== 'function') return;
    cliManualNotice = '';
    autoKickRequested = true;
    autoKickPending = true;
    setCliMode('working', '① 正在重新自动识别本机 Bitwarden CLI…', '正在检查本机候选，并逐个核对' + cliVerify + '…');
    pickBtn.disabled = true;
    retryBtn.disabled = true;
    retryBtn.hidden = true;
    startAutoWatch();
    Promise.resolve()
      .then(() => {
        const p = window.vault.autoConfigure(true);
        autoKickPending = false;
        return p;
      })
      .catch((e) => {
        cliManualNotice = '';
        const why = (e && e.message) || String(e);
        cliOk = !!window.vault.settings().cliExists;
        setCliMode('error', '① 自动识别异常', '自动识别异常：' + why + '。可重新尝试或手动选择原生 ' + cliLabel + '。');
        pickBtn.disabled = false;
        retryBtn.disabled = false;
        retryBtn.hidden = false;
      })
      .finally(() => { autoKickPending = false; syncAutoConfig(); });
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
        ? '在本机记住主密码与 API Key（仅通过' + credProtection + '加密后写入 settings.json；不勾选则只保留在本次会话内存中）'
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

  // ③ CA：启动时自动识别插件自有目录中的本机 CA；手动选择仍先展示指纹，确认后导入系统存储或插件托管 PEM
  const caCard = el('div', 'cfgstep');
  const caHead = el('div', 'cfgstep-t');
  const caSpin = el('span', 'cfgspin');
  caSpin.hidden = true;
  caSpin.setAttribute('aria-hidden', 'true');
  caHead.appendChild(caSpin);
  caHead.appendChild(el('span', null, '③ CA 证书（自动识别，可选）'));
  caCard.appendChild(caHead);
  const caStatus = el('div', 'cfgtip');
  caStatus.setAttribute('aria-live', 'polite');
  const caDetail = el('div', 'ca-detail');
  const caBtns = el('div', 'cfgfle');
  const chooseCaBtn = el('button', 'btn', '手动选择证书文件…');
  const trustCaBtn = el('button', 'btn primary', caConfirmLabel);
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
      '启动时会自动识别插件自有目录、当前绑定或 NODE_EXTRA_CA_CERTS 指向的有效 CA（PEM / CRT / CER，最大 128 KB），复制到托管 PEM 并用于本插件的 CLI 与图标请求。下方手动选择后可核对指纹；' + (caSystemStore
        ? '确认后，托管 PEM 供插件使用，同时导入当前 Windows 用户的“受信任的根证书颁发机构”。'
        : '确认后仅保存托管 PEM，不对操作系统或其他应用生效，也不修改系统信任库。') + '未确认的选择不会生效。'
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
      caStatus.textContent = '已选择证书文件，尚未生效。请仔细核对指纹与有效期，再点击「' + caConfirmLabel + '」。';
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
    const oldText = caConfirmLabel;
    trustCaBtn.textContent = caSystemStore ? '导入中…' : '保存中…';
    caStatus.textContent = caSystemStore ? '正在导入当前 Windows 用户的根证书存储，请稍候…' : '正在保存插件托管 CA，请稍候…';
    try {
      const r = await window.vault.trustCa();
      pendingCa = null;
      trustCaBtn.textContent = oldText;
      if (r && r.ok) {
        currentCaExists = true;
        currentCaInfo = r.cert || currentCaInfo;
        caStatus.textContent = (r.message || (caSystemStore ? '已导入当前用户根证书' : '已保存插件托管 CA')) + '。下次连接将使用这份 CA。';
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

  let lastCaAutoSig = '';
  const applyAutoCaState = (a) => {
    if (caBusy || pendingCa) return;
    const sig = [a.ca.status, a.ca.updatedAt, a.ca.path, a.ca.fingerprintSha256].join('|');
    if (sig === lastCaAutoSig) return;
    lastCaAutoSig = sig;
    if (a.running && (a.ca.status === 'pending' || a.ca.status === 'idle')) {
      caCard.classList.remove('done');
      caCard.classList.add('working');
      caSpin.hidden = false;
      caStatus.textContent = '正在自动检查本机已有 CA 证书…' + elapsedText(a);
      return;
    }
    caCard.classList.remove('working');
    caSpin.hidden = true;
    if (a.ca.status === 'success' || a.ca.status === 'already') {
      const fresh = window.vault.settings();
      currentCaExists = !!fresh.caExists;
      currentCaInfo = fresh.caInfo;
      currentCaPath = fresh.caPath || '';
      caCard.classList.add('done');
      const label = (currentCaInfo && currentCaInfo.sourceName) || '本机 CA 证书';
      caStatus.textContent = (a.ca.status === 'already' ? '已自动复用当前托管 CA：' : '已自动识别并配置本机 CA：') + label + (caSystemStore ? '（自动识别未修改 Windows 根证书库）' : '（已复制到插件托管 PEM，仅本插件使用）');
      renderCa();
      return;
    }
    caCard.classList.remove('done');
    if (a.ca.status === 'failure') {
      caStatus.textContent = '未自动识别到本机 CA（可选项；使用系统信任证书时无需设置）';
    }
  };

  const showAutoCliWorking = (a) => {
    let title = '① 正在自动识别本机 Bitwarden CLI…';
    if (a.phase === 'starting' || a.phase === 'checking_ca') title = '① 正在检查本机 CA 与 Bitwarden CLI…';
    else if (a.cli.status === 'scanning') title = '① 正在扫描本机可用候选…';
    else if (a.cli.status === 'verifying' && a.cli.stage === 'version') title = '① 正在检查候选 CLI 的版本…';
    else if (a.cli.status === 'verifying') title = '① 正在校验候选 CLI：' + cliVerify + '…';
    const detail = a.cli.status === 'pending' || !a.cli.message
      ? (a.message || '正在检查本机环境…')
      : a.cli.message;
    const progress = a.cli.total ? '（候选 ' + Math.min(a.cli.index || 0, a.cli.total) + '/' + a.cli.total + '）' : '';
    setCliMode('working', title, detail + progress + elapsedText(a));
    pickBtn.disabled = true;
    retryBtn.disabled = true;
    retryBtn.hidden = true;
  };

  const showAutoCliDone = (a, fresh) => {
    cliOk = true;
    cliManualNotice = '';
    const ver = a.cli.version ? '（bw ' + a.cli.version + '）' : '';
    setCliMode(
      'done',
      '① 本机 Bitwarden CLI ' + (s.platform === 'linux' ? '已选用并校验' : '已自动识别并校验'),
      '已选用并校验：' + (fresh.resolvedCli || a.cli.path || '') + ver + (s.platform === 'linux' ? '。插件绑定文件 SHA-256；需要更换版本或位置时请重新手动选择。' : '。插件绑定文件 SHA-256；更换安装位置时可在下方手动选择。')
    );
    pickBtn.textContent = '重新选择 ' + cliLabel;
    pickBtn.disabled = false;
    retryBtn.disabled = false;
    retryBtn.hidden = true;
  };

  const showAutoCliFailure = (a, extra) => {
    cliOk = false;
    const reason = extra || a.cli.error || a.cli.message || a.message || '未找到通过校验的 ' + cliLabel;
    setCliMode(
      'error',
      '① 未能自动识别可用的 Bitwarden CLI',
      '自动识别失败：' + reason + '。请从发布页安装 CLI 后点「重新自动识别」，或在下方手动选择原生 ' + cliLabel + '；插件不执行未通过核验的候选程序。'
    );
    pickBtn.textContent = '选择 ' + cliLabel;
    pickBtn.disabled = false;
    retryBtn.disabled = false;
    retryBtn.hidden = false;
  };

  const applyAutoSnapshot = (a) => {
    applyAutoCaState(a);
    if (cliBusy || cliManualNotice) return;
    if (a.running) {
      showAutoCliWorking(a);
      return;
    }
    const fresh = window.vault.settings();
    cliOk = !!fresh.cliExists;
    if (cliOk) showAutoCliDone(a, fresh);
    else if (a.phase === 'failed' || a.ok === false) showAutoCliFailure(a);
    else if (a.phase === 'ready') showAutoCliFailure(a, '绑定文件未通过存在性或 SHA-256 检查，请重新识别');
    else {
      pickBtn.disabled = false;
      retryBtn.disabled = false;
      retryBtn.hidden = false;
    }
  };

  const stopAutoWatch = () => {
    if (!autoWatchTimer) return;
    clearInterval(autoWatchTimer);
    autoWatchTimer = null;
  };
  const startAutoWatch = () => {
    if (closed || autoWatchTimer) return;
    autoWatchTimer = setInterval(syncAutoConfig, 180);
  };
  const syncAutoConfig = () => {
    if (closed || cliBusy) return;
    const a = statusReader();
    if (!a) {
      stopAutoWatch();
      return;
    }
    if (autoKickPending) {
      startAutoWatch();
      return;
    }
    if (a.running) {
      applyAutoSnapshot(a);
      startAutoWatch();
      return;
    }
    if (a.phase === 'idle' && !cliManualNotice) {
      if (autoKickRequested) {
        stopAutoWatch();
        return;
      }
      autoKickRequested = true;
      autoKickPending = true;
      setCliMode('working', '① 正在启动自动识别…', '将检查本机已有 CA 与 ' + cliLabel + '；仅绑定通过' + cliVerify + '的候选。Linux 需手动选择原生 bw。');
      pickBtn.disabled = true;
      retryBtn.hidden = true;
      startAutoWatch();
      Promise.resolve()
        .then(() => {
          const p = window.vault.autoConfigure();
          autoKickPending = false;
          return p;
        })
        .catch((e) => {
          const why = (e && e.message) || String(e);
          setCliMode('error', '① 自动识别异常', '自动识别异常：' + why + '。可重新尝试或手动选择原生 ' + cliLabel + '。');
          pickBtn.disabled = false;
          retryBtn.disabled = false;
          retryBtn.hidden = false;
          stopAutoWatch();
        })
        .finally(() => { autoKickPending = false; syncAutoConfig(); });
      return;
    }
    applyAutoSnapshot(a);
    stopAutoWatch();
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
    closed = true;
    stopAutoWatch();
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
    if (!cliOk) return showMsg('err', '尚未识别到可用 ' + cliLabel + '，请先手动选择本地 Bitwarden CLI。');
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
  syncAutoConfig();
  setTimeout(() => (firstRun && !cliOk ? pickBtn : urlI).focus(), 0);
}
