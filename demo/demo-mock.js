// 演示用的假后端：让 demo.html 在没有 uTools、没有真实密码库时也能跑界面
window.utools = {
  copyText: (t) => console.log('[copy]', String(t).replace(/./g, '*')),
  shellOpenExternal: (u) => console.log('[open]', u),
  onPluginOut: () => {},
  dbCryptoStorage: { getItem: () => null, setItem: () => {} },
};

// 演示回收站：软删后条目离开正常列表，恢复后回到原分组，字段保持不变
window.__DEMO__.trash = window.__DEMO__.trash || [];

// 演示用 favicon：真实插件走服务端 /icons 接口；离线预览只给几个域名画个字母徽标，登录条目其余走默认钥匙，其他类型保留类型字符
function demoFavBadge(letter, bg, fg) {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
    '<rect width="32" height="32" rx="7" fill="' + bg + '"/>' +
    '<text x="16" y="22" font-family="Segoe UI, Arial, sans-serif" font-size="17" font-weight="700" text-anchor="middle" fill="' + fg + '">' + letter + '</text>' +
    '</svg>';
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
const DEMO_FAVICONS = {
  'github.com': demoFavBadge('G', '#24292f', '#ffffff'),
  'platform.openai.com': demoFavBadge('O', '#10a37f', '#ffffff'),
  'platform.deepseek.com': demoFavBadge('D', '#4d6bfe', '#ffffff'),
  'gitlab.example.com': demoFavBadge('L', '#fc6d26', '#ffffff'),
  'mail.example.com': demoFavBadge('M', '#2f6fed', '#ffffff'),
};
const demo = { settings: { serverUrl: 'https://vault.example.com', email: 'you@example.com', theme: 'system', rememberPassword: false, cliPath: '', caPath: '' } };

window.vault = {
  autoConfigure: async () => ({ ok: true, ca: { ok: true, detected: false, already: true }, cli: { ok: true, detected: false, already: true } }),
  chooseCli: async () => ({ ok: true, path: "C:\\Bitwarden CLI\\bw.exe", version: "1.22.1" }),
  openDownload: () => ({ ok: true }),
  lockNow: async () => ({ ok: true }),
  trustCa: async () => ({ ok: true, message: '已加入当前用户根证书' }),
  settings: () => ({
    serverUrl: demo.settings.serverUrl,
    email: demo.settings.email,
    clientId: '',
    rememberPassword: true,
    theme: demo.settings.theme || 'system',
    hasPassword: true,
    secretsEncrypted: true,
    secretMode: 'safe-storage',
    hasApiKey: false,
    cliPath: '',
    resolvedCli: 'C:\\Program Files\\Bitwarden CLI\\bw.exe',
    cliExists: true,
    caPath: '',
    caExists: false,
    dataDir: '~/.utools-vault',
    configured: true,
  }),
  saveSettings: (p) => Object.assign(demo.settings, p || {}),
  detectCli: () => ({ path: 'C:\\Program Files\\Bitwarden CLI\\bw.exe', candidates: [] }),
  test: async () => ({ ok: true, ms: 120, status: { userEmail: demo.settings.email, status: 'unlocked' } }),
  status: async () => ({ lastSync: new Date().toISOString(), status: 'unlocked' }),
  listAll: async () => ({ items: window.__DEMO__.items, folders: window.__DEMO__.folders, ms: 3 }),
  listTrash: async () => ({ items: window.__DEMO__.trash.slice(), ms: 2 }),
  iconFor: async (host) => {
    const url = DEMO_FAVICONS[String(host || '').toLowerCase()];
    return url ? { url, retry: false } : { url: '', retry: false };
  },
  getItem: async (id) => window.__DEMO__.items.find((i) => i.id === id),
  saveItem: async () => ({ ok: true }),
  createItem: async () => ({ ok: true, id: 'demo' }),
  removeItem: async (id) => {
    const at = window.__DEMO__.items.findIndex((x) => x.id === id);
    if (at < 0) throw new Error('条目不存在');
    const item = window.__DEMO__.items.splice(at, 1)[0];
    item.deletedDate = new Date().toISOString();
    window.__DEMO__.trash.push(item);
    return { ok: true };
  },
  restoreItem: async (id) => {
    const at = window.__DEMO__.trash.findIndex((x) => x.id === id);
    if (at < 0) throw new Error('条目不在回收站');
    const item = window.__DEMO__.trash.splice(at, 1)[0];
    delete item.deletedDate;
    window.__DEMO__.items.push(item);
    return { ok: true, item };
  },
  createFolder: async (name) => {
    const f = { id: 'demo-' + Date.now(), name: String(name) };
    window.__DEMO__.folders.push(f);
    return { ok: true, folder: f, id: f.id };
  },
  renameFolder: async (id, name) => {
    const f = window.__DEMO__.folders.find((x) => x.id === id);
    if (f) f.name = String(name);
    return { ok: true, folder: f };
  },
  removeFolder: async (id) => {
    window.__DEMO__.folders = window.__DEMO__.folders.filter((x) => x.id !== id);
    window.__DEMO__.items.forEach((i) => {
      if (i.folderId === id) i.folderId = null;
    });
    return { ok: true };
  },
  sync: async () => ({ ok: true }),
  dispose: () => {},
};
