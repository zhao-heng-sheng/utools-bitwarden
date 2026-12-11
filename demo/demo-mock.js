// 演示用的假后端：让 demo.html 在没有 uTools、没有真实密码库时也能跑界面
window.utools = {
  copyText: (t) => console.log('[copy]', String(t).replace(/./g, '*')),
  shellOpenExternal: (u) => console.log('[open]', u),
  onPluginOut: () => {},
  dbCryptoStorage: { getItem: () => null, setItem: () => {} },
};

const demo = { settings: { serverUrl: 'https://vault.example.com', email: 'you@example.com', theme: 'system', rememberPassword: false, cliPath: '', caPath: '' } };

window.vault = {
  installCli: async () => ({ ok: true, path: 'C:\\Users\\you\\.utools-vault\\bin\\bw.exe', version: '1.22.1', ms: 168000 }),
  installState: () => ({ phase: 'download', got: 9437184, msg: '通过镜像下载 v1.22.1' }),
  trustCa: async () => ({ ok: true, message: '已加入当前用户根证书' }),
  settings: () => ({
    serverUrl: demo.settings.serverUrl,
    email: demo.settings.email,
    clientId: '',
    rememberPassword: true,
    theme: demo.settings.theme || 'system',
    hasPassword: true,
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
  getItem: async (id) => window.__DEMO__.items.find((i) => i.id === id),
  saveItem: async () => ({ ok: true }),
  createItem: async () => ({ ok: true, id: 'demo' }),
  removeItem: async () => ({ ok: true }),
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
