# bitwarden密码库 · uTools 插件

专为**自建 Bitwarden / Vaultwarden** 服务端做的 uTools 插件：在 uTools 里查看和编辑密码库的全部字段，改完立刻同步回你自己的服务端。

> 也能连官方 Bitwarden 云（vault.bitwarden.com），但它的设计目标是自建服务端——填服务端地址和账号即可，数据不出你的服务器。

内置 Bitwarden 官方 CLI（`bw serve`）作为数据通道，界面是一个不依赖框架的单页应用（原生 HTML/CSS/JS，无构建步骤）。

![主界面](screenshot/main.png)

## 功能

- **三栏布局**：分组 / 条目列表 / 详情编辑，标题与内容列之间可拖动调宽
- **全文搜索**：标题、用户名、网址、备注、自定义字段；`↑` `↓` 切换候选，`Enter` 打开
- **编辑即同步**：标题、用户名、密码、网址、备注、自定义字段修改后点「保存」，自动 `bw sync` 推送到服务端
- **一行一项**：每个字段独占一行（标签 + 输入框），窗口缩小时不挤压
- **分组管理**：分组栏右键可新建 / 重命名 / 删除；拖动分组可调整顺序（顺序存在本地）
- **条目整理**：条目可拖动到其它分组；右键可置顶（📌）/ 取消置顶 / 删除；分组内可拖动排序
- **TOTP**：默认隐藏验证码字段，需要时在设置里打开
- **首次配置向导**：自动探测 `bw.exe`，填服务端、邮箱、主密码、CA 证书即可连接
- **离线演示**：`demo/demo.html` 用虚构数据直接双击打开，方便预览界面

## 安装

### 方式一：插件应用市场

在 uTools 插件应用市场搜索「bitwarden密码库」安装（发布后可用）。

也可以直接下载 [Releases](https://github.com/zhao-heng-sheng/utools-bitwarden/releases) 里的 `bitwarden-vault-1.0.4.upxs`，拖进 uTools 窗口即可安装。

### 方式二：开发模式

1. 打开 uTools → 应用市场 → 安装 **uTools 开发者工具**
2. 新建/导入本项目目录（`plugin.json` 所在目录）
3. 点「安装（开发模式）」→「打开」

## 首次配置

第一次打开会弹出「连接你的密码库」向导：

| 字段 | 说明 |
| --- | --- |
| 服务端地址 | 例如 `https://vault.example.com`，官方云填 `https://vault.bitwarden.com` |
| 邮箱 | 密码库账号邮箱 |
| 主密码 | 用于 `bw unlock`，可选择记住（明文存在本机配置文件，权限 0600） |
| bw.exe 路径 | 一般自动探测，找不到时手动指定 |
| CA 证书 | 服务端用自签名证书时填写 PEM 路径，公共证书留空即可 |

需要本机装有 **Bitwarden CLI**（`bw`）。没装的话先装：

```powershell
npm install -g @bitwarden/cli
# 或从 https://github.com/bitwarden/cli/releases 下载 bw-windows-*.zip 解压
```

也可以把 `bw.exe` 放到 `%USERPROFILE%\.utools-vault\bin\bw.exe`，插件会优先用它。

配置保存位置：`%USERPROFILE%\.utools-vault\settings.json`（Windows，权限 0600）。

## 数据与安全

- 所有请求都发生在**本机**：插件通过 `bw serve` 在 `127.0.0.1:18089-18092` 起一个本地 HTTP 服务，再与你的服务端通信
- 不收集、不上报任何数据；没有遥测
- 主密码默认不保存；勾选「记住主密码」后以明文写入本机 `settings.json`（仅当前用户可读）
- 渲染层拿不到 Node 能力：文件与进程操作全部在 `preload.js` 里完成，页面只调用白名单方法

## 使用

- `Ctrl+K` / 点击搜索框：聚焦搜索
- 右键分组：新建 / 重命名 / 删除
- 右键条目：新建 / 置顶 / 复制密码 / 删除
- 拖动条目到左侧分组：移动分组
- 拖动分组：调整顺序
- 顶部「新建」：新建条目（列表空白处右键同样可以）
- 顶部 ↻：从服务端同步最新数据并刷新列表（保存/删除后也会自动同步）

## 常见问题

**连接时报 `The decryption operation failed`**
主密码不正确。常见原因是把 `.env` 里的值连同首尾引号一起粘贴了，或密码里有多余空格。

**`connect ETIMEDOUT`**
服务端不可达。检查地址、端口、VPN/内网通路。

**`unable to verify the first certificate` / `self-signed certificate`**
服务端使用自签名证书。设置里填 CA 证书（PEM）路径，插件会以 `NODE_EXTRA_CA_CERTS` 传给 CLI。

**提示找不到 bw.exe**
在设置里手动填写路径，或 `npm i -g @bitwarden/cli` 后重新探测。

## 开发

```
index.html      # 界面结构
app.js          # 全部前端逻辑（无框架）
styles.css      # 样式
preload.js      # 与 bw CLI / bw serve 通信，暴露 window.services
plugin.json     # uTools 插件清单
demo/           # 离线演示（虚构数据）
screenshot/     # 截图
```

改完代码在开发者工具里「卸载（开发模式）→ 安装 → 打开」，uTools 会缓存旧代码。页面资源带 `?v=` 版本号，改动后记得加一。

`bw serve` 的响应形态是 `{ success, data }`，创建条目/分组的 id 在 `data.id` 里。

## 许可

MIT

## 换一台电脑：环境自动搭

目标机器上什么都没有也能跑起来，三步：

1. **装 Bitwarden CLI**：打开插件 → 右上角 `⚙ 设置` → 「运行环境」点 **自动下载**。
   插件会查 GitHub 最新 release，下载官方的 `bw-windows-*.zip`（约 21 MB 单文件，不依赖 Node），
   解压到 `%USERPROFILE%\.utools-vault\bin\bw.exe`，跑一次 `bw --version` 和 `bw serve --help` 校验后才算装好；
   直连失败会自动换 ghproxy 等镜像重试。
2. **自建服务用了自签名证书**：在「CA 证书」里选 `.pem`，点 **信任此证书**（只写当前用户的根证书区，不需要管理员）。
   Node 版 CLI 走 `NODE_EXTRA_CA_CERTS`，Go 版 CLI 走系统证书池，所以这一步对自动下载的新版是必需的。
3. **填服务器地址、邮箱、主密码**，点「保存并测试」。测试通过后直接进密码库。

配置和缓存都在 `%USERPROFILE%\.utools-vault\`：`settings.json`（可留空主密码）、`cache.json`（首屏秒开用）、`runtime.json`（bw serve 端口）、`bin\bw.exe`。

## 数据流

```
uTools 插件（渲染层）
   │  window.vault.*              preload.js（Node 上下文）
   ▼
bw serve  127.0.0.1:1808x  ◀──  bw unlock --passwordenv 拿 88 位会话
   │  HTTP /list /object /sync
   ▼
你的 Vaultwarden / Bitwarden 服务端
```

## 更新日志

**1.0.4**（2026-12-11）
- 新机器一键装：设置里「运行环境 → 自动下载」，直接拉官方 Go 版 bw（约 21 MB，不依赖 Node），下载→解压→校验版本与 serve 全自动，直连失败切 ghproxy 镜像。
- 首次向导把「安装 Bitwarden CLI」提到第一步，检测不到 bw 时不再只报错。
- 新增「信任此证书」：把自建服务的 CA 写进当前用户根证书区（免管理员），解决 Go 版 CLI 只认系统证书池的问题。
- 安装逻辑抽到 `lib/installer.js`，向导与设置页共用。

**1.0.3**（2026-12-11）
- 主题切换：跟随系统 / 浅色 / 深色。
- 顶栏精简为「新建 ↻ ⚙」。
- 下拉框自绘样式；修复设置弹窗过高时底部按钮被挤出。
- 列表渲染与搜索优化，千条级库不再卡顿。

**1.0.2**（2026-12-11）
- 条目右键新增收藏 / 取消收藏。
- 列宽可拖动，分组与条目支持拖拽排序与右键增删改。
- 保存后自动同步服务端。

**1.0.1**（2026-12-10）
- 首个公开版本：三栏浏览、全字段编辑、保存即同步、TOTP 查看。
