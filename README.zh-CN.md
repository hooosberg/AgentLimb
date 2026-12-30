# AgentLimb

[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat-square)](./LICENSE)
[![Chrome Web Store](https://img.shields.io/badge/Chrome%20%E5%95%86%E5%BA%97-5.0%E2%98%85%20%C2%B7%20560%2B%20%E7%94%A8%E6%88%B7-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/agentlimb/hldldfepjhljhbcneojddjkkodkjglof)
[![GitHub stars](https://img.shields.io/github/stars/hooosberg/AgentLimb?style=flat-square)](https://github.com/hooosberg/AgentLimb/stargazers)
[![Platforms](https://img.shields.io/badge/%E8%B7%A8%E5%B9%B3%E5%8F%B0-Windows%20%7C%20macOS%20%7C%20Linux-555?style=flat-square)](#快速开始)

[English](./README.md) · **简体中文**

**[Chrome 应用商店一键安装 (5.0★)](https://chromewebstore.google.com/detail/agentlimb/hldldfepjhljhbcneojddjkkodkjglof)** · **[独立官网](https://agentlimb.com/)** · **[Tedcub 桌面端（原生内置）](https://github.com/hooosberg/tedcub)** · [离线压缩包](https://github.com/hooosberg/AgentLimb/releases/latest) · [中文教程与配置文档](https://hooosberg.com/apps/agentlimb/?utm_source=agentlimb&utm_medium=readme) · [B 站实战课（¥549 三课合集）](https://hooosberg.com/courses/?utm_source=agentlimb&utm_medium=readme)

当前版本：**v0.9.8 / l31** · **标准 MIT 开源协议（个人与商业均可免费使用）**（变更记录见 [CHANGELOG.md](./CHANGELOG.md)）。

> **v0.9.8 / l31 更新亮点**：本地桥接 P0 安全加固（零操作损耗、保留 `autoTrust` 与 `v0.9.7` 全部极速链路）——新增防 DNS Rebinding `Host` 校验、移除全站 `ACAO: *` 仅放行 `chrome-extension://` Origin、`POST /api/tool` 启用 `0600` 本机随机 Bearer Token 强鉴权并拒绝网页 `Origin`/`Sec-Fetch-Site` 与非 JSON 请求（`agentlimb_client.py` 自动读/缓存并在 `401` 时刷新重试）、未授权 SSE 隔离消息广播、`upload_file` 基于 `realpathSync` 拦截 SSH/云凭据/浏览器 Profile/`.env` 及软链绕过（138/138 测试全绿）。延续 **v0.9.7** 长链条极速流水线（端到端提速 **86.5%**，**23 轮压至 3 轮**）。

**AgentLimb 是一款跨平台、MIT 开源的 Chrome 浏览器控制扩展 + 纯本地 MCP 宿主（`127.0.0.1`），让任意支持 MCP 的 AI 智能体都能直接操控你正在使用的真实浏览器。**  
开箱原生内置于 **[Tedcub](https://github.com/hooosberg/tedcub)（免配置 macOS / Windows 开源多智能体桌面工作台）**，并无差别通用适配 **腾讯 WorkBuddy、豆包 MCP、Claude Code、OpenAI Codex、Cursor、Antigravity、Windsurf、Trae、Cline、Roo Code** 等全部标准 MCP 客户端，支持 **Windows / macOS / Linux**（Chrome / Edge / Brave / Arc）。

### 核心优势

- **标准 MIT 开源 · 加固本地回环（`v0.9.8`）**：OSI 标准 MIT 协议（个人与企业商用零风险），纯本地回环通信、零云端中转、零 npm 第三方依赖，并内置防 DNS Rebinding、精确扩展 CORS、`POST /api/tool` `0600` Bearer Token 强鉴权、SSE 广播隔离与 `upload_file` 敏感路径/软链拦截。
- **长链条极速流水线与复杂 SPA 穿透（`v0.9.7`）**：复杂多弹窗网页操作从 **23 轮压至 3 轮（端到端提速 86.5%）**——单流水线 `browser_batch`（支持跨弹窗 `text+role` 免预读直点与末尾带图）、新弹窗 `delta.dialogInteractive` 零回合内联 `ref`、慢三方 iframe 卡加载时主文档就绪提前放行、`read_page(mode:"diff")` 增量快照（省 **96%** 字节）、Retina 1:1 CSS 视口直截（省 **70%** 体积），并原生打通 `closed` Shadow DOM 与 Lexical/ProseMirror 富文本输入。
- **已上架 Chrome 官方商店（5.0★ 满分 · 560+ 用户）**：支持商店一键安装，也提供离线解压包满足国内直装需求。
- **复用真实登录态 + 多标签后台并发（不抢焦点）**：直接驱动你日常已登录的 Chrome，Cookie / 登录态 / 插件全部保留；支持在独立橙色标签组内**同时操控多个后台标签页**，通过焦点模拟运行，不打扰你当前看网页。
- **原生后台大文件上传（`upload_file`）**：无需弹出系统文件选择框、不抢焦点，支持多图/多文件与视频大文件直接注入上传，非常适合**自动化上传视频节目、多平台图文分发、表单批量录入**等真实生产场景。
- **多浏览器 Profile 路由 + 17 个原生完整工具**：通过 `browser` 参数同时区分控制多个 Chrome 账号窗口；原生自带网络请求抓包（`read_network_requests`）、控制台日志（`read_console_messages`）、JS 执行（`javascript_eval`）、无障碍树定位（`read_page`/`find`）、等待（`wait`）与单次 20 步批量执行（`browser_batch`）。

### 与同类浏览器控制 MCP 工具对比

| 维度 | **AgentLimb (v0.9.8)** | Playwright / Puppeteer MCP | 常规单标签扩展 MCP |
|---|---|---|---|
| **开源协议** | **MIT（免费、可商用）** | Apache-2.0 / MIT | 不一 |
| **Chrome 应用商店** | **已上架（5.0★ · 560+ 用户）** | 无（CLI/无头浏览器） | 多数仅支持手动解压 |
| **复用真实登录态 / Cookie** | **支持（日常 Chrome 直连）** | 不支持（空白无头环境易风控） | 支持 |
| **多标签后台并发不抢焦点** | **支持（后台焦点模拟）** | 仅无头模式 | 多数需抢占前台焦点 |
| **多 Chrome 账号窗口路由** | **原生支持（`browser` 参数）** | 需手动启动多实例 | 较少支持 |
| **后台静默大文件/视频上传** | **原生支持（`upload_file`）** | 仅无头模式 | 较少支持 |
| **长链条极速合批与省流快照** | **单流水线 `browser_batch`（`text+role` 直点）+ `mode:"diff"`（省 96%）+ 1:1 截图（省 70%）** | 单步往返 + 整页重读 | 单步往返 |
| **闭影 DOM 与富文本框架穿透** | **原生支持（`open`/`closed` Shadow DOM + Lexical/ProseMirror）** | 仅开放 Shadow / 需手写脚本 | 部分支持 |
| **网络抓包与控制台调试** | **原生支持（200 条环形缓冲）** | 支持 | 部分支持 |
| **通用 AI 客户端适配** | **全兼容（对话 Agent + IDE 均可）** | 全兼容 | 部分绑定特定 IDE |

**复制提示词即完成首次授权，之后可自动重连。** 智能体软件里的 MCP 启用/信任仍由该软件处理；复制打开的 30 分钟窗口内，第一个连上来的 AI 自动受信，全程没有确认页也没有配对码。侧边栏没连接时提供接入提示，连接后变成聊天窗。
侧边栏开不开，AI 都能干活，它会在自己的后台标签页里操作，不打扰你当前看的页面。

---

## 快速开始

> **推荐方式（30 秒接入）：** 直接从 **[Chrome 应用商店安装 AgentLimb](https://chromewebstore.google.com/detail/agentlimb/hldldfepjhljhbcneojddjkkodkjglof)** → 打开插件侧边栏 → 点击「复制连接提示词」发给你的 AI（AI 会自动帮你装好 `~/.agentlimb` 宿主并配好 MCP）。  
> 如需离线手动安装，请按以下步骤操作：

```bash
# 1. 检查 Node.js >=18，然后安装本地 MCP 宿主并生成配置 JSON
node --version
bash scripts/install.sh --client-name "WorkBuddy" --client-kind "workbuddy"
# Windows: powershell -ExecutionPolicy Bypass -File scripts/install.ps1 --client-name WorkBuddy --client-kind workbuddy

# 2. Chrome 加载插件
#    chrome://extensions → 开发者模式 → 加载已解压的扩展程序 → 选择本目录
#    Windows：本目录必须放在纯英文路径（如 C:\AgentLimb）
#    路径含中文会加载失败，详见下方说明

# 3. 点击插件侧栏的「复制连接提示词」，把提示词交给目标智能体
#    复制本身就授权了这次接入（30 分钟窗口），提示词里没有任何码要填进配置
#    在软件要求时启用/信任 MCP，并按需重载

# 4. 从当前智能体会话调用 AgentLimb ping 与 tabs_context 验收；不会出现任何确认页
```

安装器只负责安装宿主文件和打印 JSON，不会写入任何智能体软件配置。复制提示词打开的接入窗口 30 分钟有效、只授权一个 AI；窗口过期就再点一次复制，不需要改配置或重启。客户端配置格式、MCP 启用/信任入口由各软件决定；不要把通用 JSON 示例当成已启用。

> **Windows 用户注意：插件目录必须解压到纯英文路径**（如 `C:\AgentLimb`）。
> 路径含非 ASCII 字符（最常见的是中文用户名，如 `C:\Users\张三\Desktop`）会让 Chrome 拒绝加载，报
> `Could not load javascript 'kernel/control/content/a11y-tree.js' for script.`
> 含空格不影响；macOS / Linux 不受此限制。已在真实 Windows（Edge 155 / Chrome 156）实测确认。

本地调试（不装 Claude Code 也能跑）：

```bash
node bin/agentlimb.mjs mcp       # stdio MCP；收到 initialize 后启动桥接
node bin/agentlimb.mjs status    # 探测桥接是否在线
npm test                         # 协议端到端测试（含模拟扩展）
```

## 连不上时按顺序排查

每一步只排除一个阶段，前一阶段通过不代表后一阶段可用。

| 现象 | 含义 | 怎么办 |
|---|---|---|
| Windows 上扩展加载失败，报 `Could not load javascript …` | 插件目录路径含中文（非 ASCII 字符） | 把目录挪到纯英文路径（如 `C:\AgentLimb`）再加载；含空格不影响 |
| 工具调用返回「未授权」 | 30 分钟接入窗口过期，或已被另一个 AI 用掉 | 再点一次「复制连接提示词」，不用改配置或重启 |
| 软件里能看到 AgentLimb，但工具没反应 | 配置合并了，但该软件没启用/信任 MCP，或进程没起来 | 在软件里启用并信任 MCP，然后重启它的 MCP 进程 |
| 完全没有反应 | 宿主可能不在配置指向的位置 | `node bin/agentlimb.mjs status`，并确认 `~/.agentlimb/host/mcp-server.mjs` 存在 |
| 第二个 AI 接不过来 | 第一个 AI 忙时，controller 独占浏览器任务锁 | 等当前任务结束；忙碌时拒绝强切是设计如此 |
| 首次连接要等一会 | Service Worker 当时在休眠 | 打开侧栏即可唤醒，否则最长约 1 分钟自动连上 |

只有你真正要用的那个会话里 `ping` 与 `tabs_context` 成功，才算连接可用。端口可达、信任文件存在、别的客户端连上，都不能替代这一步。

---

## 架构

```
┌─────────────┐  stdio MCP   ┌──────────────────────┐  SSE(推送)  ┌─────────────────────┐
│ 智能体软件   │ ◄──────────► │  host/mcp-server.mjs │ ◄───────── │ 扩展 Service Worker  │
│ (任意客户端) │  JSON-RPC    │  host/bridge-server  │  POST(回传) │ debugger 持久会话     │
└─────────────┘              └──────────────────────┘            │ + content scripts    │
                        127.0.0.1:8765-8780(最多16个宿主)         └─────────────────────┘
```

三个角色，零依赖（纯 Node 内置模块 + 原生 JS，无 npm 包）：

| 层 | 文件 | 职责 |
|---|---|---|
| 扩展后台 | `kernel/control/background/` | 桥接客户端(SSE/POST)、CDP debugger 管理、工具路由 |
| 页面脚本 | `kernel/control/content/` | a11y 树生成（document_start 常驻）、控制指示器 |
| 侧栏 | `ui/sidepanel/` | 连接提示词、按 AI 隔离的聊天、客户端管理、设置（无确认页） |
| 本地宿主 | `host/` `bin/` | MCP stdio 服务器 + 本地 HTTP/SSE 桥接 |
| 共享 | `kernel/shared/constants.js` `kernel/control/host/tools.js` `kernel/prompt/` | 协议常量、工具目录（双端同源）、提示词生成 |

### 安装、客户端信任与浏览器授权是不同阶段

安装器部署 `~/.agentlimb` 并打印 `mcpServers.agentlimb` 配置。用户把它合并到目标软件的真实配置后，还需按软件要求启用/信任 MCP。侧栏的「复制连接提示词」同时完成授权：扩展打开一个 30 分钟窗口，窗口内第一个连上来的未知 AI 自动受信，**没有确认页、没有配对码**。窗口过期或已被用掉时，工具调用会立刻返回「未授权」，让用户再点一次复制即可，不用改配置或重启。只有当前目标会话调用 `ping` 和 `tabs_context` 成功，才证明连接可用。

宿主为客户端名称与类型组合建立稳定身份文件；旧版共享 `client-id.json` 不会继承信任。同身份已存信任可自动重连，且不会抢当前聊天窗；新身份需要一次接入窗口。运行时旧目录、可达端口、信任文件或其他客户端成功，都不能单独证明当前客户端已经连接。

扩展最多同时连接六个 MCP 宿主并保留各自 trust；`connectedClientId` 标记唯一 controller。已信任客户端握手不自动抢控制，显式切换仅在任务空闲时生效；忙碌时拒绝强切。其他客户端非 `ping` 工具按宿主 deadline 排队，过期不执行。

## 交互原则

- **侧边栏与控制彻底解耦**：工具调用走 SW ↔ 桥接，与侧栏是否打开无关。
- **未连接**：侧栏提供复制提示词；顶部还可打开设置。
- **已连接**：侧栏就是和当前 controller 的聊天窗。顶栏保留复制提示词和设置入口，并显示当前 AI 与已配对数量。每条消息自动带上
  当前标签的截图 + 标题/URL + 正文摘录 + 可交互元素 ref，所以「这页讲什么」「帮我点这个」
  都不需要先截图或先报标签。Enter 发送、Shift+Enter 换行。
- **AI 的回复回到同一个窗口**（`say` 工具），操作过程折叠成一行「执行了 N 步操作」，
  点开才展开，聊天流不被日志淹没。
- **页面内的控制反馈**：辉光边框 + 幽灵光标，用户在哪个标签都能看到 AI 在动哪个标签。
- **多客户端信任独立保留**：临时断线和 MCP 退出只标记离线；设置里的移除仅撤销所选客户端信任。
- **多客户端隔离与同客户端多会话真并行**：不同 AI 客户端之间保持单 controller 串行保护，另一个已信任客户端不会因启动或握手自动抢控制，忙碌时不强切；同一受信任客户端的多个并发会话则按 `tab:<tabId>` 分桶真并行操作不同标签（同标签自动串行，默认粘性标签按通道独立隔离）。`ping` 只检查，不抢控制。

## 效率设计（对照参考实现的关键优化）

旧版（已归档的 0.2 时代代码）的控制链路是 HTTP 轮询，每一跳都有损耗。本版逐项修正：

| # | 旧版问题 | 本版方案 |
|---|---|---|
| 1 | SW 每 300ms 轮询桥接队列，加 50ms 忙轮询；SW 挂起靠 alarm 重启 relay | SSE 长连接推送，host→ext 零延迟；POST 回传；alarm 只做兜底唤醒 |
| 2 | 每个动作 `debugger.attach` + `detach`（每次 10–50ms，且和 DevTools 抢锁） | **按标签持久 attach**，in-flight 去重，仅在被 Chrome 踢掉时重连 |
| 3 | 内容脚本按需注入，每次快照都问一遍 | manifest `document_start` 全帧常驻 a11y 脚本，ref 映射用 WeakMap 缓存 |
| 4 | 只能操作前台标签 | `Emulation.setFocusEmulationEnabled` 焦点模拟 + 自动静音，**后台标签可操控**，不抢用户焦点 |
| 5 | 截图固定 PNG，高分屏体积大且坐标需换算 | **Retina 1:1 CSS 视口直出（`1/dpr`，体积省 70% 且点击坐标 1:1 对齐）** + JPEG 自适应质量（75→10） |
| 6 | 一步一个工具调用，来回 RTT 与中间 DOM 重复扫描叠加 | **首尾单次 Digest 的极速 `browser_batch`**（单次 20 步、跨弹窗 `text+role` 语义直点、CDP 焦点缓存、末尾原生带图） |
| 7 | task_plan / task_step_done / task_complete / task_fail 四个工具 + 侧栏进度渲染纯开销 | **极简收口移除**（15 个精简浏览器工具，另有本地 `say` 与 `ping`） |
| 8 | 慢三方广告/统计 iframe 拖住 `tab.status="loading"` 傻等 15 秒超时 | **主文档稳定探测提前放行 `navigate`**，主帧 `readyState` 与节点数落定即返回（慢子帧站点实测 `16s → 1.8s`） |
| 9 | 打开弹窗或页面复查时每次都重拉整页树，浪费轮次与上下文 | **零回合内联 `delta.dialogInteractive` 弹窗新 `ref`**、`read_page` 激活弹窗置顶 + **`mode:"diff"`（省 96% 字节）** |
| 10 | 后台隐藏标签受 `rAF` 节流卡顿；`closed` Shadow DOM 与富文本框架拒收普通赋值 | 后台隐藏标签跳过 `rAF` 直读同步布局；`chrome.dom.openOrClosedShadowRoot` 闭影穿透；可取消 `beforeinput` + 宏任务对齐刷入 Lexical/ProseMirror |

其他细节：CDP 命令全部带超时；console/network 在持久会话上常驻捕获（环形缓冲 200 条，支持按 `requestId` 直读响应体）；
密码/敏感字段在 a11y 树里直接脱敏；同源 iframe 与 open/closed shadow DOM 可走入树并带坐标偏移；原生 JS `alert`/`confirm`/`prompt` 阻塞弹窗可通过 `computer({ action: "dialog" })` 直接放行。

## 工具清单（17 个，含本地 `say` 与连通检查 `ping`）

`tabs_context` `tab_new` `tab_close` `tab_activate` `read_page` `find` `computer`
`form_input` `upload_file` `navigate` `javascript_eval` `wait` `read_console_messages`
`read_network_requests` `browser_batch` `say` `ping`

目录定义在 `kernel/control/host/tools.js`，扩展和 MCP 宿主共用同一份，改一处两端同步。

## 多浏览器 / 多账号路由（Multi-browser routing）

80% 的单浏览器用户完全零感知；当你同时打开 2 个及以上 Chrome 账号配置文件（均安装 AgentLimb，例如多账号运营场景）时，无需修改 MCP 配置即可同时或分别操控多个浏览器：

- **自动识别账号 + 侧栏一键复制与改名**：每个 Chrome 配置文件自动生成持久标识（`Profile-xxxxxx`），并尝试读取当前登录的 Google 账号邮箱作为默认名称。侧栏底部常驻极简「当前浏览器」标识条，**点击即可一键复制标识**发给 AI，点击「改名」（或进入「设置 → 高级」）可自定义简短备注名（如 `work`、`personal`），保存后实时同步给宿主。
- **工具层可选 `browser` 参数**：全部 17 个浏览器工具（含 `navigate`、`tabs_context`、`computer`、`upload_file`、`say`、`ping` 等）均支持传入可选参数 `browser`（支持精确 ID、精确名称或无歧义子串匹配，如 `"work"` 自动匹配 `"work@example.com"`），可并行或顺序驱动不同浏览器。
- **双通道自动提示与消歧**：当同时有 2 个及以上浏览器在线时，工具返回结果会自动注入 `MULTI-BROWSER (auto)` 提示，列出所有在线浏览器的名称与 ID；若你的指令没有指明操作哪个浏览器，AI 会先向你确认目标浏览器再执行操作。

## 目录

```
manifest.json                  MV3（debugger / sidePanel / tabGroups / alarms）
kernel/shared/constants.js     协议常量、SSE 帧类型、storage keys
kernel/control/host/tools.js   工具目录（唯一事实源）
kernel/control/background/
  service-worker.js            入口：装配 + 消息路由 + alarm 保活
  bridge-client.js             端口发现、SSE、配对管理、user_message 队列
  debugger.js                  持久 attach / 焦点模拟 / 自适应截图 / 事件捕获
  router.js                    15 个浏览器工具的执行器
kernel/control/content/
  a11y-tree.js                 document_start 全帧注入：ref 映射 + 可访问性树
  indicator.js                 辉光边框 / 幽灵光标 / 停止按钮
kernel/prompt/build-prompt.js  侧栏复制的连接提示词（中英）
ui/sidepanel/                  连接引导、当前 AI 聊天和多客户端设置
host/bridge-server.mjs         HTTP+SSE 桥接、信任注册表、tool_call 关联
host/mcp-server.mjs            stdio MCP ↔ 桥接
bin/agentlimb.mjs              CLI：install / config / doctor / mcp / status / pair-status / uninstall
host/install.mjs               共享安装逻辑与 MCP JSON 配置生成
host/diagnostics.mjs           只读连接阶段诊断
scripts/install.sh|ps1         Node 版本检查后委托 CLI 安装
tests/                         Node 原生 test runner，含端到端协议测试
```

## 验收边界

- `npm test` 是自动化协议和模块测试；`node scripts/live-test.mjs` 使用独立临时 HOME、Chrome profile、扩展副本及端口进行浏览器/MCP 集成测试，并清理本轮临时数据，不触碰日常 `~/.agentlimb` 安装。
- 此前的 live 与跨平台测试报告属于历史基线，不代表当前源码版本的验收结果。
- 真实智能体客户端中的配置加载/信任，以及指定模型和猴子测试仍需独立验收；没有观测证据时不宣称通过。

## 已知边界

- 同时最多发现 `BRIDGE_PORTS` 定义的候选 MCP 宿主（8765~8780，防 Winsock 端口枯竭）；一个 controller 独占当前浏览器任务锁。不同 AI 的信任、聊天记录与草稿隔离。
- 侧栏聊天是「留言」语义：消息随 Agent 下一次工具结果送达（Agent 空闲时不会主动推送）。
- `javascript_eval` 走 CDP，对 CSP 严格的页面仍可执行（debugger 权限）。
- 首次连接依赖 SW 被唤醒：装好后 Chrome 运行时 SW 基本常驻；若遇休眠，最长约 1 分钟内自动连上（打开侧栏可立即触发）。

## 与旧版的关系

本仓库 `main` 分支就是当前维护线（即此工作树的内容）。0.2 时代的旧版（cowork_local）
已归档到分支 [`archive/cowork-local`](https://github.com/hooosberg/AgentLimb/tree/archive/cowork-local)，
不再更新；旧版保留任务进度机制、HTTP 轮询桥接、
12 语言 i18n 与 agentlimb.com 官网。

> **可选配合使用（[SOP.md](https://github.com/hooosberg/SOP.md) · [技术白皮书](https://hooosberg.com/sop/)）**：AgentLimb 与 `SOP.md` 互相独立、都能单独用。如果需要跨天跑多步网页任务，`SOP.md` 用纯文本保存步骤、断点和平台避坑记录（`trails.log`），下次不用重新教一遍流程。

## 链接

| | |
|---|---|
| 独立官网 | https://agentlimb.com/ |
| GitHub | https://github.com/hooosberg/AgentLimb |
| 黄金搭档流程记忆规范（`SOP.md`） | https://github.com/hooosberg/SOP.md |
| SOP.md 起步模板与实战笔记 | https://hooosberg.com/sop/?utm_source=agentlimb&utm_medium=readme |
| 中文教程与 B 站实战课（¥549 三课合集，桌面端微信/支付宝下单省 iOS 渠道税） | https://hooosberg.com/apps/agentlimb/?utm_source=agentlimb&utm_medium=readme · https://hooosberg.com/courses/?utm_source=agentlimb&utm_medium=readme |
| Tedcub 开源生态家族 | [Tedcub（macOS & Windows 开源桌面工作台）](https://github.com/hooosberg/tedcub)（[社区讨论](https://github.com/hooosberg/tedcub/discussions)） · [Tedcub Robot（真物理 MuJoCo 具身工作台）](https://github.com/hooosberg/tedcub-robot)（[产品页](https://hooosberg.com/apps/tedcub-robot/?utm_source=agentlimb&utm_medium=readme)） · [SOP.md](https://github.com/hooosberg/SOP.md) |
| 生态配套工具 | [LeanTake 录屏](https://leantake.hooosberg.com/zh?utm_source=agentlimb&utm_medium=readme) · [NeedleVox 离线语音输入](https://needlevox.hooosberg.com/zh?utm_source=agentlimb&utm_medium=readme) · [Tedcub 官网](https://tedcub.hooosberg.com/zh?utm_source=agentlimb&utm_medium=readme) |

如果 AgentLimb 帮你的工作流省下了时间，欢迎在 GitHub 点个 Star：https://github.com/hooosberg/AgentLimb
