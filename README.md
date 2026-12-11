# bitwarden密码库 · uTools 插件

一个给自建 **Bitwarden / Vaultwarden** 用的 uTools 插件：在 uTools 里浏览、搜索、编辑密码库的全部字段，保存后直接同步回你自己的服务端。

- 数据只在你的电脑和你的服务器之间流动，没有中转、没有遥测。
- 界面是原生 HTML/CSS/JS，无框架、无构建步骤，装完即用。
- 数据通道是本机的 Bitwarden CLI（`bw`），由你自己安装、自己掌控。

![主界面](screenshot/main.png)

## 功能

- **三栏布局**：分组 / 条目 / 详情，列宽可拖动
- **即时搜索**：标题、用户名、网址、备注、自定义字段，千条级库仍然跟手
- **全字段编辑**：标题、用户名、密码、网址、备注、自定义字段、TOTP
- **保存即同步**：保存或删除后自动 `bw sync`，服务端立即更新
- **条目录入**：内置密码生成器（可调长度、是否带符号）
- **整理**：条目可拖到其它分组、分组内可拖动排序、右键置顶 / 收藏 / 删除
- **分组管理**：左侧分组栏右键可新建 / 重命名 / 删除，拖动可调整顺序
- **主题**：跟随系统 / 浅色 / 深色
- **离线演示**：`demo/demo.html` 用虚构数据双击即可预览界面

## 安装

### 方式一：插件应用市场

在 uTools 插件应用市场搜索「bitwarden密码库」安装。

### 方式二：upxs 离线包

下载 [Releases](https://github.com/zhao-heng-sheng/utools-bitwarden/releases) 里的 `bitwarden-vault-1.0.5.upxs`，拖进 uTools 窗口即可安装。

### 方式三：开发模式

1. 在 uTools 应用市场安装 **uTools 开发者工具**
2. 新建/导入本项目（`plugin.json` 所在目录）
3. 点「安装（开发模式）」→「打开」

## 前置：自己装一份 Bitwarden CLI

插件**不下载、也不打包** CLI——请从官方渠道自行安装，版本与来源都由你把关。

```powershell
# 方式 A：npm
npm install -g @bitwarden/cli

# 方式 B：从官方 Release 下载解压后，把 bw.exe 所在目录加进 PATH
# https://github.com/bitwarden/cli/releases
```

装好后在终端里 `bw --version` 能输出版本号即可。插件会自动探测 PATH 上的 `bw.exe`；放在别处时，在「设置 → 指定 Bitwarden CLI」里手动选一次。

## 首次配置

第一次打开会弹出连接向导：

| 字段 | 说明 |
| --- | --- |
| 服务端地址 | 例如 `https://vault.example.com`，官方云填 `https://vault.bitwarden.com` |
| 邮箱 | 密码库账号邮箱 |
| 主密码 | 仅用于本机 `bw unlock`，可选择记住 |
| bw.exe 路径 | 一般自动探测，找不到时手动指定 |
| CA 证书 | 服务端用自签名证书时填 PEM 路径，公共证书留空 |

配置发到 `%USERPROFILE%\.utools-vault\settings.json`。

## 数据与安全

- **凭据加密存放**：主密码与 API Key 用系统钥匙串（Electron `safeStorage`）加密，退化到 Windows DPAPI，不写明文；文件权限收在本机当前用户下。
- **会话不落盘**：`bw unlock` 拿到的会话密钥只存在内存里，不进磁盘；进程退出即失效。
- **自动锁定**：空闲 5 分钟自动锁定，退出插件 60 秒后自动锁定；设置页有「立即锁定」。
- **只在本地通信**：`bw serve` 绑定 `127.0.0.1:1808x`，插件只跟它说话，由它与你的服务端通信。
- **渲染层无 Node 权限**：文件与进程操作全部在 `preload.js`，页面只能调用白名单方法。
- **不拼 shell**：调用 `bw` 一律走 `execFile` + 参数数组，不经 shell，参数里的内容不会被当成命令解释。
- **无网络请求**：插件本身不访问任何第三方接口，不收集、不上报任何数据。

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl+F` / `Ctrl+K` | 聚焦搜索 |
| `↑` `↓` | 搜索框内切换候选；列表内切换条目 |
| `Enter` | 打开选中条目 |
| `Ctrl+N` | 新建条目 |
| `Ctrl+S` | 保存当前条目 |
| `Alt+↑` / `Alt+↓` | 上一条 / 下一条 |
| `Esc` | 关闭弹窗 / 取消当前操作 |

## 常见问题

**`The decryption operation failed`**
主密码不正确。常见原因是把 `.env` 里的值连同首尾引号一起粘贴了，或密码里带了多余空格。

**`connect ETIMEDOUT`**
服务端不可达。检查地址、端口、内网/VPN 通路。

**`unable to verify the first certificate`**
自建服务用了自签名证书。在设置里填 CA 证书（PEM）路径；Go 版 CLI 走系统证书池，可以在同一页点「信任此证书」（写入当前用户根证书区，不需要管理员）。

**提示找不到 bw.exe**
在设置里点「选择 bw.exe」手动指定，或确认 `bw --version` 在终端能跑。

## 目录结构

```
plugin.json       # uTools 插件清单
index.html        # 界面结构
app.js            # 启动、事件、快捷键
preload.js        # 与 bw / bw serve 通信，暴露 window.vault
styles.css        # 全部样式（浅色 / 深色两套变量）
js/
  base.js         # 全局命名空间与工具
  util.js         # 文本、时间、转义
  store.js        # 状态、设置、数据访问
  ui.js           # 列表 / 详情 / 分组渲染
  settings.js     # 设置弹窗与首次向导
demo/             # 离线演示（虚构数据）
tests/            # 自检脚本
screenshot/       # 截图
```

## 开发

```bash
npm test          # 自检：语法、清单、渲染层隔离、无外链、无本机痕迹
```

改完代码，在 uTools 开发者工具里「卸载（开发模式）→ 安装 → 打开」，否则 uTools 会用缓存的旧代码。页面资源带 `?v=` 版本号，改动后记得加一。

`bw serve` 的响应是 `{ success, data }`，新建条目/分组的 id 在 `data.id` 里。

## 更新日志

**1.0.5**（2026-12-11）
- 按应用市场审核意见整改：**移除插件内自动下载 Bitwarden CLI 的逻辑与内置下载目录**，CLI 改为用户自行从官方渠道安装，插件只负责探测与手动指定。
- 凭据改用系统钥匙串（`safeStorage`）/ Windows DPAPI 加密后存储，不再明文落盘；不再对外宣称不可靠的文件权限。
- 会话密钥不再写入 `runtime.json`，只留在内存；新增空闲 5 分钟 / 退出 60 秒自动锁定。
- 调用 `bw` 全部改为 `execFile` + 参数数组，去掉 shell 拼接（命令注入面）。
- 顶层文件全量清理：删除演示/测试残留，仓库重建为发布所需的最小文件集。
- 新增 `npm test` 自检与 CI。

**1.0.4**
- 新增「信任此证书」，解决 Go 版 CLI 只认系统证书池的问题。
- 首次向导在检测不到 CLI 时给出明确指引。

**1.0.3**
- 主题切换（跟随系统 / 浅色 / 深色）；顶栏精简为「新建 ↻ ⚙」。
- 列表虚拟化，千条级库滚动与搜索不再卡顿。

**1.0.2**
- 条目右键新增收藏；分组与条目支持拖拽排序与右键增删改。
- 保存后自动同步服务端。

**1.0.1**
- 首个公开版本：三栏浏览、全字段编辑、保存即同步、TOTP 查看。

## 许可

MIT
