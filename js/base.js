// base.js — 全局常量与状态（最先加载）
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
  trash: [],
  trashView: false,
  trashLoaded: false,
  trashError: '',
  restoringId: null,
  folders: [],
  typeFilter: 'all',
  folderFilter: 'all',
  kw: '',
  selId: null,
  work: null,
  dirty: false,
  isNew: false,
  // 非空表示当前仅显示系统加密快照的只读预览，等待实时联网核实替换。
  preview: null,
  lastCacheWrite: null,
};