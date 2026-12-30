# 变更记录

版本号规则：`APP_VERSION`（语义版本，用户可见）+ `APP_BUILD`（内部构建标记）。
两者定义在 `kernel/shared/constants.js`，`manifest.json` 与 `package.json` 必须同步镜像——
**改版本时只改这三个文件**，测试和文档都从这三个地方读，不需要逐处替换。

版本显示在侧栏「关于」页（`version_name`，形如 `0.5.7-l8`）和宿主 `/health` 的 `version` 字段。

> **改 manifest 的 `version` 有个额外好处**：Chrome 的扩展代码缓存键是「扩展 ID + 版本号 + 文件路径」，
> 所以每次 bump 都会顺带清掉缓存，避免「点了 ↻ 还在跑旧 SW」这类灵异问题。

---

## 0.9.8 / l31 — 2026-12-30

**本地桥接 P0 安全加固（防 DNS Rebinding、收紧 CORS、`POST /api/tool` 强鉴权、SSE 隔离与 `upload_file` 敏感路径拦截）**

- **`Host` 校验与精确扩展 CORS（`host/bridge-server.mjs`）**：仅放行 `127.0.0.1:<port>`、`localhost:<port>`、`[::1]:<port>` 请求头以防 DNS Rebinding（其余返回 `403`）；移除全站 `Access-Control-Allow-Origin: *`（含 500 兜底），仅对 `chrome-extension://` Origin 精确回显并放行 `OPTIONS` 预检，非扩展网页与 `Origin: null` 一律 `403`；全量响应附带 `X-Content-Type-Options: nosniff`，`/health` 增加 `Cache-Control: no-store`。
- **`POST /api/tool` 本机 Bearer Token 强鉴权（`host/bridge-server.mjs` · `scripts/agentlimb_client.py`）**：启动时生成 32B 随机令牌写入 `~/.agentlimb/bridge-<port>.token`（`0600` 权限，进程退出清理）；强制 `Authorization: Bearer <token>`（`timingSafeEqual`，`401`）、`Content-Type: application/json`（`415`），拒绝任何携带 `Origin` 或 `Sec-Fetch-Site` 的浏览器请求（`403`）并限制 16MB 请求体上限（`413`）。Python RPC 客户端 `agentlimb_client.py` 自动读取并缓存令牌（支持 `AGENTLIMB_RPC_TOKEN` 覆盖），遇 `401` 自动刷新重试一次。
- **SSE 广播隔离与 `/api/message` 加固（`host/bridge-server.mjs`）**：`/api/message` 拒绝跨站/同站网页来源并强制 JSON；`USER_MESSAGE` 与 `AGENT_MESSAGE` 改为 `grantedOnly: true` 广播，防止未授权 SSE 连接窃听消息正文或截图；`REVOKED` 校验 `client_id` 匹配。
- **`upload_file` 敏感路径与软链绕过拦截（`host/bridge-server.mjs`）**：`normalizeUploadFiles` 使用 `realpathSync` 同时校验原路径与软链真实目标，拦截 `~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.kube`、`~/.docker/config.json`、`~/.config/gcloud`、`~/.azure`、`~/.agentlimb`、浏览器 Profile/Keychain/Cookies/Safari、`.env`/`.env.*`（放行 `.example`/`.sample`/`.template`/`.dist`）、`.netrc`/`.npmrc`/`.pypirc`/`.git-credentials`、SSH 私钥及 `/etc/shadow` 等敏感系统文件（正常媒体、文档与良性软链零影响）。
- **回归测试补强（`tests/protocol.test.mjs` · `tests/upload-file.test.mjs`）**：新增 DNS Rebinding、CORS/Origin、`Sec-Fetch-Site`、`text/plain`、Token 缺失/错误/权限 `0600`、未授权 SSE 隔离与敏感路径/软链绕过回归测试，全量 `138/138` 自动化测试全绿通过。`autoTrust` 零点击配对体验与 `v0.9.7` 全部提速链路完全无损保留。

## 0.9.7 / l30 — 2026-12-29

**长链条复杂网页极速流水线（单回合语义批处理、零回合弹窗 `ref` 内联、闭影穿透与 1:1 视口直截）**

- **消除后台标签 `rAF` 节流、慢三方 iframe 15s 超时与 `status=loading` 8s 冷阻塞（`kernel/control/content/a11y-tree.js` · `kernel/control/background/router.js`）**：后台隐藏标签（`document.hidden`）跳过 `requestAnimationFrame` 直接读取同步布局；`navigate` 在慢三方子帧拖住 `loading` 时探测主文档 `readyState` 与 DOM 节点稳定即提前放行（实测 `16s → 1.8s`）；`pageMessage` 仅对 `discarded` 休眠标签执行前置重载。
- **`browser_batch` 极速单流水线与状态缓存（`router.js` · `debugger.js` · `tab-marker.js`）**：多步批处理仅在首尾采集一次 `AGENTLIMB_STATE_DIGEST` 并复用标签句柄，砍掉中间步骤的空等与重复 DOM 扫描（10 步后台批处理提速 `65%`）；按标签缓存 CDP `focusEmulated` 与已归组状态；批处理末尾截图通过 `batchImage` 原生返回图像块，避免 JSON 双份 Base64 膨胀。
- **零工具膨胀打通现代复杂 DOM（`a11y-tree.js` · `state-delta.js` · `tools.js`）**：保持 17 工具精简集不变；接入 `chrome.dom.openOrClosedShadowRoot` 原生穿透 `closed` Shadow DOM；`form_input` 对 `contenteditable` 前置派发可取消 `beforeinput` + 原生编辑管线以兼容 Lexical/ProseMirror/Slate；`read_page` 默认置顶当前打开的弹窗并新增 `mode: "diff"`（快照体积省 `96%`）与 `scope`；动作触发新弹窗时在 `delta.dialogInteractive` 零回合内联可交互 `ref`；`computer` 与 `form_input` 支持 `text + role` 即时语义寻址及内部滚动容器定位。
- **1:1 CSS 视口极速截图、原生 JS 弹窗防死锁与网络响应体直读（`debugger.js` · `mcp-server.mjs`）**：高分屏（`DPR > 1`）默认按 `1 / dpr` 输出 1:1 CSS 像素视口截图并附带 `viewport` 尺寸与滚动坐标（体积减少 `70%` 且点击坐标 1:1 对齐）；自动放行 `beforeunload` 并支持 `computer({ action: "dialog" })` 处理 `alert`/`confirm`/`prompt`；`read_network_requests` 支持传 `requestId` 读取响应体。
- **全量回归与真机长链条基准（`tests/speed-fastpath.test.mjs` · `scripts/longchain-bench.mjs`）**：复杂创作者 SPA 长链条操作从 23 轮压至 3 轮（端到端提速 `86.5%`），并经外网 5 大真实站点实盘压测加固，全套 `136/136` 项自动化测试与 Zero-PII 审计全绿通过。

## 0.9.6 / l29 — 2026-12-18

**动作后轻量页面增量回执（`UNCHANGED_STATE` 防无效点击）与 4 层结构化报错标签**

- **动作后零副作用轻量页面增量（`kernel/shared/state-delta.js` · `kernel/control/content/a11y-tree.js` · `kernel/control/background/router.js`）**：新增 `AGENTLIMB_STATE_DIGEST` 亚毫秒级页面状态指纹（URL、标题、滚动位移、焦点与密码脱敏输入摘要、可见弹窗/告警、勾选展开态、DOM 节点数与文本哈希），在 `computer`（`click`/`type`/`key`/`scroll`/`drag`）与 `form_input` 执行后自动附带紧凑 `delta` 摘要；若动作未引起任何可观测变化则显式标出 `warning: "UNCHANGED_STATE"`，帮助上层 AI 立刻识破无效点击并减少多余的确认性 `read_page`/截图轮次。探针严格零副作用（不触发唤醒重载或孤立世界注入）。
- **4 层结构化报错定责标签（`kernel/shared/fault-layer.js` · `host/mcp-server.mjs` · `host/bridge-server.mjs` · `kernel/control/background/router.js` · `host/install.mjs`）**：所有 MCP 工具报错自动前置清晰错因层（`[agent_protocol]` / `[browser_permission]` / `[bridge_runtime]` / `[target_page]`）与一句可执行排障建议，同时完整保留原始报错文本向后兼容；HTTP `/api/tool` 与 `browser_batch` 同步附带 `faultLayer` 字段；`host/install.mjs` 同步安装 `kernel/shared/fault-layer.js` 确保独立运行时完整。
- **全量回归测试通过（`tests/fault-delta.test.mjs` · `tests/install.test.mjs`）**：新增 6 项错因分层、增量对比与路由集成单测，全量 `131/131` 项自动化测试全绿且 Zero-PII 审计 0 命中。

## 0.9.5 / l28 — 2026-12-16

**多 Agent 真并行无饿死调度、通道级粘性标签隔离与队列过期自动唤醒**

- **同客户端多会话真并行调度（`kernel/control/background/bridge-client.js`）**：当同一受信任 AI 客户端的多个并发会话共享同一 Chrome Profile 时，不再因对方工具在飞（`activeTools > 0`）被迫跌入 `waitingTools` 后卡死在 `taskChannels` 锁上饿死 65 秒；现直接分发至按 `tab:<tabId>` 隔离的 `toolLanes` 真并行执行（操作同一标签时仍自动串行保护，互不踩踏），并在 `drainWaiting()` 同步补齐同客户端放行逻辑。
- **`discover()` 巡检自动唤醒过期排队 & 提前回报真实排队超时（`kernel/control/background/bridge-client.js`）**：补齐 `discover()` 在 `TASK_IDLE_MS`（30s）空闲到期后的 `drainWaiting()` 唤醒调用，彻底消除前序 AI 未调 `say` 导致跨客户端排队无人拉起的问题；排队超时定时器提前 `1500ms` 上报 `browser busy; queued action expired without execution`，避免被宿主机同刻 `65000ms` 定时器覆盖真实原因。
- **按通道隔离默认粘性标签 `agentTabId`（`kernel/control/background/router.js` · `service-worker.js`）**：新增 `channelAgentTabs` 按桥接端口隔离各会话默认粘性标签（断连自动清理），避免多 Agent 并行时省略 `tabId` 误串到其他会话的标签页。
- **全量回归测试通过（`tests/chat-switch-lifecycle.test.mjs`）**：新增 4 项多 Agent 并发与队列唤醒回归测试，全量 `125/125` 自动化测试全绿。

## 0.9.4 / l27 — 2026-12-15

**SSE 瞬断宽限期、心跳僵尸连接回收、`upload_file` 动态挂载重试与 `javascript_eval` 可控超时**

- **SSE 瞬断 3s 宽限期与 35s 心跳僵尸回收（`host/bridge-server.mjs`）**：Chrome 后台 Service Worker 瞬断重连时保留 3 秒宽限期再释放会话，同时新增 35 秒心跳巡检自动清理僵死 SSE 句柄，避免长时间任务出现假断连或僵尸连接占位。
- **`upload_file` 动态挂载重试与非 `disabled` 优先匹配（`kernel/control/background/router.js`）**：文件输入节点尚未渲染完成时自动执行 1.5s 动态挂载重试，存在多个 `<input type="file">` 节点时优先匹配可见且未 `disabled` 的有效上传控件。
- **`javascript_eval` 可控 `timeoutMs` 与非阻塞引导（`host/mcp-server.mjs` · `kernel/control/host/tools.js`）**：支持显式配置超时参数，并在脚本超时时返回清晰的非阻塞拆分引导，防止长轮询脚本卡死单次调用。
- **全量回归测试通过（`tests/reliability-fixes.test.mjs`）**：`121/121` 项自动化测试全绿。

## 0.9.3 / l26 — 2026-12-13

**旧标签 CDP 隔离世界兜底、`file://` 权限诊断与多浏览器路由对齐**

- **预存旧标签 CDP 隔离世界兜底（`kernel/control/background/router.js` · `kernel/control/content/a11y-tree.js`）**：扩展刚安装/重载前已打开的存量标签缺少静态 content script 时，`router.js` 自动通过 `Page.createIsolatedWorld` 注入 `a11y-tree.js` 并经 `window.__agentlimbDispatch` 响应 `read_page`/`find`/`form_input`/`wait`（随导航与关闭自动清理上下文）；同步支持 `file://` 本地文件页面访问权限精准检测（`chrome.extension.isAllowedFileSchemeAccess`）。
- **`tabs_context` 始终返回已连浏览器档案与防猜名约束（`host/mcp-server.mjs` · `kernel/control/host/tools.js`）**：无论连接 1 个还是多个 Chrome Profile，均在 `tabs_context` 中返回 `browserProfile` 与 `connectedBrowsers`，并将全部 17 个工具的 `browser` 参数说明收紧为必须先调用 `tabs_context`/`ping` 获取真实 ID/Label、严禁首调盲猜。
- **打包前 Zero-PII 自动审计硬门（`scripts/package.mjs`）**：构建 `dist/agentlimb-chrome.zip` 前自动扫描全部打包目录与文件，拦截任何私人本地路径、`.env`/`.db`、私钥或密钥泄漏。

## 0.9.2 / l25 — 2026-12-12

**连接稳健性修复：根治 `navigate` 假完成竞态与休眠标签 `Receiving end does not exist` 报错**

- **修复 `waitForTabLoad` 假完成竞态（`kernel/control/background/router.js`）**：`navigate`（含 `back` / `forward`）更新标签 URL 时显式传入 `expectNewLoad` 与 `previousUrl`，不再因旧页面尚未切换 `status === 'complete'` 而提前 `0ms` 返回，彻底消除紧随其后的 `read_page` / `wait` 撞上未就绪渲染进程报错。
- **自动唤醒休眠标签与瞬态断连重试（`kernel/control/background/router.js`）**：`pageMessage` 新增 `wakeOrWaitTab` 与 `isTransientDisconnectError` 退避重试——命中 Chrome 内存节省程序休眠的 `tab.discarded` 标签时自动后台静默 `reload` 并等待加载完成，命中 `status === 'loading'` 时自动等载完再发送消息；补充识别 Chrome 应用商店不可注入页面，并在 `chrome.permissions` 仍返回 `<all_urls>` 的真实 Chrome「点击时（On click）」扣留权限场景下，通过新开/新导航标签快速识别并精确提示改为「在所有网站上（On all sites）」。
- **新增 4 项独立隔离回归测试（`tests/reliability-fixes.test.mjs`）**：覆盖休眠标签自动唤醒、`navigate` 真加载等待竞态与两类「On click」网站权限受限诊断。

## 0.9.1 / l24 — 2026-12-12

**稳定性和容错升级：修复字符串 `ref="ref=N"` 误报、跨标签排队雪崩超时与多浏览器猜名诱导**

- **兼容 `"ref=N"` / `"N"` 字符串引用并补全 `find` 穿透（`kernel/control/content/a11y-tree.js`）**：`resolveRef`、`formInput` 与 `tagFileInput` 统一通过 `normalizeRefKey` 剥离可选 `ref=`/`ref:`/`#` 前缀，杜绝 AI 照抄 `read_page` 输出时触发 `unknown ref ref=109` 误杀及报错双 `ref=`；`find` 同步支持穿透 open Shadow DOM 与同源 `iframe`（累计偏移坐标）。
- **按标签分桶调度 & 解除 `tab_close`/`tabs_context`/`ping` 队头阻塞（`kernel/control/background/bridge-client.js`）**：将全局单一串行 `toolChain` 重构为按 `tab:${tabId}` / `tab:sticky` 独立隔离的执行队列；`ping`、`tabs_context` 与紧急止损 `tab_close` 不再排在卡死标签后干等 `65000ms`；同步改用按通道计数器管理 `operatingChannels`，消除并发完成时提前清锁问题。
- **`pageMessage` 真实超时熔断 & 并发 CDP 域初始化（`router.js` · `debugger.js`）**：`pageMessage` 真正落地 `timeoutMs`（默认 `8000ms`）`Promise.race` 熔断，不再无视参数死等到外层 `65000ms`；`debugger.attach()` 并发启用 `Page`/`Runtime`/`Network` 三域（单域超时 `5000ms`），大幅压缩首次附着耗时。
- **消除多浏览器猜名诱导（`host/mcp-server.mjs`）**：移除 `instructions` 中按邮箱前缀猜测 `browser` 名的示例，明确要求首次操作先无参调用 `tabs_context` 或 `ping` 获取真实 `id`/`label`。
- **新增 5 项独立隔离回归测试（`tests/reliability-fixes.test.mjs`）**：全套 `112` 项单测全绿通过。

## 0.9.0 / l23 — 2026-12-03

**新增原生文件上传模块 `upload_file`（CDP `DOM.setFileInputFiles`，无弹窗不抢焦点）**

- **新增 `upload_file` MCP 工具**：支持向任意 `<input type="file">` 节点一次性按顺序上传单个或多个本地文件（支持 `ref` 定位或 CSS `selector` 定位，默认匹配 `input[type="file"]`，自动穿透 open Shadow DOM 与同源 iframe，并兼容 `<label>` 或上传容器解包）。
- **全程后台静默直传**：通过 CDP `DOM.setFileInputFiles` 由 Chromium 浏览器进程原生挂载本地文件并触发可信 `input`/`change` 事件，绕过页面 CSP 限制，不弹出系统文件选择框、不抢占前台窗口焦点或鼠标键盘。
- **宿主侧路径预检与跨平台兼容**：`host/bridge-server.mjs` 在转发前自动展开 `~/`、`~\`、`%USERPROFILE%` 与 `file://` URL（支持 macOS / Linux / Windows，自动去外层引号）并转为绝对路径，使用 `statSync` 校验每个文件存在且为常规文件（同样覆盖 `browser_batch` 内嵌的 `upload_file` 动作）；同步在 `scripts/agentlimb_client.py` 增加 `upload_file()` 便捷接口。
- **Chrome 应用商店 + GitHub 双轨跨平台接入优化**：`kernel/prompt/build-prompt.js` 的 Gate 0 Step 1 现同时解析离线解压目录（绝对路径）与 Chrome 应用商店自动解压目录（`Extensions/<id>/<version>` 相对路径），并补全 macOS / Linux / Windows 的 Vivaldi 路径；同时提示 AI 优先使用 `upload_file` 而非点击系统文件选择框。
- **扩展与宿主版本一致性检测**：扩展握手 `GRANT` 上报真实扩展版本号，宿主 `ping` 区分返回 `hostVersion`、`extensionVersion` 与 `versionMismatch`，在 Chrome 商店静默自动升级扩展后可即时提示刷新 `~/.agentlimb` 并重载 MCP。
- **工具目录与回归测试**：工具集从 16 个扩充至 17 个，新增 `tests/upload-file.test.mjs` 与 Chrome 商店/Windows 路径发现回归测试。

## 0.8.2 / l22 — 2026-11-15

**修复被占用端口返回非 2xx 时的连接/内存泄漏（感谢 PR #3）**

- 在 `kernel/control/background/bridge-client.js` 的 `probe()` `finally` 块中补充 `controller.abort()`：当局部端口被其他服务占用并返回 HTTP 404 等非 2xx 响应时，立即释放未消费的响应体与传输句柄，避免后台轮询持续累积未关闭请求与内存。
- 新增 `tests/discovery-cleanup.test.mjs` 与 `tests/pairing-speed.test.mjs` 端口碰撞回归测试。

## 0.8.1 / l21 — 2026-11-11

**Chrome Web Store 权限合规修复**

- 移除未使用的 `scripting` 权限；保留 manifest 声明的静态 content scripts。
- Windows 兼容性自检不再要求 `chrome.scripting` API。

## 0.8.0 / l20 — 2026-11-10

**移除网站记忆功能**

- 移除 `site_memory` MCP 工具、网站记忆设置入口、安装/CLI 记忆管理入口及相关提示与测试入口。
- 工具目录从 17 个调整为 16 个；浏览器执行能力保持现有工具集。

## 0.7.0 / l19 — 2026-10-30

**Windows 与 Mac 全平台快速会话切换、同客户端即时接管与端口防耗尽优化**

- **同客户端新建会话毫秒级接管（告别 Windows New Chat 断联）**：优化 `WIRE.HELLO` 与 `trust` 握手逻辑。在 AI 客户端（如 WorkBuddy、Cursor 等）中开启新会话或重置上下文时，识别相同 `clientId` 并直接执行无缝接管（Takeover），自动解除上一会话未执行 `say` 结束语时遗留的 30 秒空闲任务锁定，同时保全各会话通道连接（不误杀旧端口长连接），新旧会话任意一方下达指令均可秒级响应，新会话无需等待即可直接操作。
- **任务锁继承与首动作零延迟派发**：在 `WIRE.TOOL_CALL` 路由中引入同客户端锁继承机制。新会话在上一会话未调用 `say` 的情况下发送首个工具调用时，系统直接继承并转移控制权至新通道，坚决避免请求被推入 `waitingTools` 等待超时，彻底解决 Windows 上用户新建 Chat 时响应卡顿与断连假死。
- **桥接端口池扩充（8765–8780，防 Winsock TIME_WAIT 耗尽）**：将 Bridge 默认可用候选端口从 6 个扩展至 16 个（8765~8780，测试端口同步扩充至 28765~28780）。有效抵御 Windows 系统在快速切换对话、反复重启 MCP 宿主进程时 Winsock 短暂占用的 `TIME_WAIT` 端口枯竭问题，保证会话重连总能秒级命中可用端口。
- **任务完结与会话重置标签防漂移**：在 `stopAllDriving`、任务完结以及侧栏手动切换/断开客户端时主动重置 `agentTabId`，避免用户在开启全新任务或切换至其他标签浏览时，操作目标意外漂移或错误锁定回旧任务的历史标签页。

---

## 0.6.9 / l18 — 2026-10-26

**Windows 安装路径提示、兼容性自检与 Windows CI 修复**

- **Windows 安装路径必须纯英文（实测结论）**：在真实 Windows（Edge 155 / Chrome 156）上确认，扩展目录含中文时加载失败，报 `Could not load javascript 'kernel/control/content/a11y-tree.js' for script.`；含空格不受影响，macOS 同路径完全正常。这是 Windows 特有的路径处理问题，与加载方式无关（CDP 加载与命令行原生宽字符加载均失败）。README 的快速开始与排障表已标注，避免中文用户名用户把插件解压到桌面后无从下手。
- **新增 Windows 兼容性自检脚本**：`node scripts/windows-compat-test.mjs env|browsers|install|pathsonly` 一条命令检查系统版本、已装浏览器与内核、扩展能否真正加载并连上桥接、`install` 落位与 8765–8770 端口占用。配套 `.github/workflows/windows-compat.yml`，可在真实 Windows 跑器上复跑，并用 Chrome for Testing 做命令行加载的交叉验证。
- **修复 Windows 上连续三个版本失败的 CI**：`tests/protocol.test.mjs` 的 `SseClient` 原本只放过 `AbortError`，而 Windows 用 `TerminateProcess` 结束子进程时对端发 RST，undici 抛 `TypeError: terminated`，逃逸成未处理拒绝，把一条本该通过的用例判成失败。现在把「对端关闭连接」视为正常收尾。Windows 侧 113 项单测 0 失败，主分支 CI 恢复全绿。

---

## 0.6.8 / l17 — 2026-10-25

**多步任务生命周期平滑感知与标签防闪烁优化**

- **多步任务生命周期平滑感知（杜绝单步闪烁）**：将单步工具执行中（`busy`）与整体任务生命周期（`operating`）彻底解耦。在多步动作之间的思考、生成 Token 或等待网络期间，标签分组绝不提前解散，全程稳固保持橙色分组与 `⏳ AgentLimb` 沙漏；标签栏平稳如初，告别“做完一步解散、下一步又建组”的闪烁问题。
- **任务终点自动解散与安全兜底**：当 AI 调用 `say` 明确宣布任务结束、用户点击 Stop 或连接断开时，系统毫秒级判定整体任务完成，平滑触发 600ms 退出解散恢复普通状态；同时内置 8 秒空闲安全兜底超时，防止未调用 `say` 的单步外部脚本悬挂。
- **扩展代码缓存与自动化测试加固**：增加任务间歇保持与最终解散的自动化防退化测试，113 项全量单测全绿守护。

---

## 0.6.7 / l16 — 2026-10-25

**多终端连接动态同步与“断开即消失”、全域标签操作视觉感知（沙漏 + 橙色分组）与后台焦点隔离**

- **多终端连接动态同步与“断开即消失”**：侧栏左上角与设置「已连接设备」页面全面与真实在线连接同步，支持动态呈现多 Chrome Profile 与多 AI 客户端在线状态；设备断开后立即从连接列表中消失，总数与列表实时一致，表现层更加契合。
- **全域标签操作视觉感知（沙漏 + 橙色分组）与任务完成自动解散**：重构并引入 `tab-marker.js` 统一拦截器，无论是 `tab_new` 新建标签还是直接操作已有标签（`navigate`, `read_page`, `click_element`, `form_input`, `computer` 等），统一作为操作过程中的动态状态行为：执行期间纳入橙色 `AgentLimb` 分组并实时显示沙漏 `⏳ AgentLimb`；操作完成后自动解除分组（`ungroup`），标签恢复普通状态，橙色分组自动消失，不常驻打扰标签栏。
- **后台焦点隔离与无干扰浏览守护**：坚守后台焦点隔离不变量，标签归组与操作全程使用 CDP 焦点模拟（`Emulation.setFocusEmulationEnabled`）与 `agentTabId` 锚定机制，用户切换到其他标签页（例如看电影、处理日常文档）完全不受打扰，不抢焦点、不漂移目标。

---

## 0.6.6 / l15 — 2026-10-25

**HTTP Tool RPC 原生支持、独立常驻桥接服务与多端口探针自适应客户端**

- **HTTP Tool RPC 原生端点 (`POST /api/tool`)**：Bridge 服务新增支持直接通过 HTTP POST 调用已挂载的浏览器工具，外部本地进程（如自动化脚本、Python/Node 客户端、独立代理程序）可直接发送 `{ tool, arguments, timeoutMs }` JSON 调用，具备毫秒级低延迟响应、精准错误透传与多浏览器 Profile 路由能力。
- **独立常驻 Bridge 模式与 CLI 指令 (`agentlimb bridge`)**：新增 `bin/agentlimb.mjs bridge` 命令与 `AGENTLIMB_STANDALONE` 环境变量支持，支持桥接服务在脱离短周期 MCP stdio 管道的情况下长期独立驻留，为多任务、长期后台自动化工作流提供高可用桥梁。
- **官方开箱即用 Python 客户端 (`scripts/agentlimb_client.py`)**：新增无第三方依赖的标准 Python RPC 客户端，自带 8765~8770 动态端口探针自适应（告别端口漂移困扰），并封装 `call_tool`、`eval_js`、`get_tabs` 等常用便捷接口，全面兼容多 Chrome Profile 目标定向路由。
- **自动化稳定性与状态检测优化**：优化 Bridge 端口探测与长任务执行心跳，强化多浏览器/多窗口环境下工具调用的稳定性。

---

## 0.6.5 / l14 — 2026-10-24

**多浏览器 / 多 Chrome 账号轻量路由 + 关于页版本升级检测**

- **多浏览器路由（`browser` 可选参数）**：全部 16 个浏览器工具新增可选 `browser` 参数（支持精确 Profile ID、自定义名称或账号邮箱子串匹配，如 `"work"` 自动匹配 `"work@example.com"`），单浏览器用户零感知，多开浏览器时可同时或分别控制不同 Chrome 配置文件。
- **浏览器标识自动识别与改名**：扩展自动生成持久 `Profile-xxxxxx` 并尝试读取当前 Chrome 登录的 Google 账号邮箱作为默认名称；侧栏底部新增轻量「当前浏览器」一键复制与「改名」入口（可在「设置 → 高级」自定义名称并实时同步给宿主）。
- **多浏览器自动提示与消歧**：当同时有 2 个及以上浏览器连上宿主时，工具返回结果自动注入 `MULTI-BROWSER (auto)` 提示，列出所有在线浏览器名称与 ID；若用户指令未指明操作哪个浏览器，提示 AI 先向用户确认。
- **关于页版本升级检测**：「设置 → 关于」新增版本检测与升级提示，打开设置时自动静默对比 GitHub 最新版本，发现新版时在设置首页与关于页同时显示提醒并提供一键前往下载入口。

---

## 0.6.4 / l13 — 2026-10-23

**操作指示极简化：只在分组标签显示沙漏**

- **只保留分组标签沙漏**：AI 正在操作时，橙色分组标签芯片显示 `⏳ AgentLimb`，完成后恢复 `AgentLimb`。
- **移除多余动画与图标变化**：去掉网页标签页标题前缀、去掉页面顶部胶囊横幅、去掉侧栏翻转沙漏动画（侧栏只保留圆点 +「正在操作」文案）、去掉插件工具栏图标徽标变化。怎么简单怎么来。

---

## 0.6.3 / l12 — 2026-10-23

**网站记忆真正“自动”；操作中有沙漏**

- **修复：真实 WorkBuddy 发了贴吧帖却一次都没调用 `site_memory`**。原因：只靠 `initialize.instructions` 的软提示词，
  而部分客户端按需加载工具、不一定把 instructions 交给模型。现在宿主在**模型一定会读到的工具结果**里自动提示：
  首次 `navigate` / `tab_new` 到某个网站时，附上该站手册（没有则提示“尚无记录，做完请 record 一次”）；
  AI 用 `say` 收尾时，对本次操作过却没记录的网站提醒一次（每站只提醒一次，不唠叨；一次性试探可跳过并告知“未保存”）。
  记忆出问题时绝不影响浏览器操作。
- **沙漏**：AI 驱动某个标签期间，该标签标题前加 `⏳`（页面自己改标题也会保持），页面顶部出现“⏳ AgentLimb 正在操作…”胶囊；
  标签组芯片变为 `⏳ AgentLimb`；侧栏状态点变成翻转的沙漏。`tabs_context` 返回的标题会去掉这个前缀。
- **测试**：新增 `tests/busy-indicator.test.mjs`；记忆自动提示 3 项单测。

---

## 0.6.2 / l11 — 2026-10-23

**安装即授权：不再要求先点「复制提示词」**

- **默认自动授权**：装了 MCP 宿主的 AI 工具一连上就受信，不用任何点击；每个新 AI 都如此（不再是“一次复制只放行一个”）。
  侧栏「高级 → 自动授权 AI 工具」可关闭，关闭后回到原来的 30 分钟复制窗口；已授权的 AI 仍可在「已连接」里随时移除。
- **网站记忆页**：宿主不可达时不再显示一个空的关闭开关，而是展示默认开启和默认位置；宿主比插件旧时明确提示「宿主需更新」，而不是笼统的“桥接未运行”。
- **测试**：新增 `tests/memory-mcp.test.mjs`（零配置首次会话自动建默认目录并下发提示词；会话 1 写、会话 2 读）；`onboarding-window` 补自动授权三项；
  新增 `npm run live:memory`——以真实 MCP 客户端身份连用户的 Chrome：配对、开后台标签、操作、写记忆、新进程读回。
- **取舍**：本机任何程序只要起 MCP 宿主就能被信任（原来仅 30 分钟窗口内一次）。与旧版 cowork_local“安装即授权”一致；想要更严格就关掉开关。

---

## 0.6.1 / l10 — 2026-10-23

**网站记忆加固：把提示词里的纪律变成代码不变量**

- **写入加固**：站点名白名单校验，`../` 之类无法逃出知识库目录；写入前自动脱敏（密码/Token/Cookie/Bearer/JWT/验证码，命中时工具返回 WARNING）；
  相同知识不重复写、单节 10 条 / 变更记录 30 条上限、`brief` 每节只读最新 5 条；`stale` 改为按「连续失败」计，成功一次即恢复；
  playbook 读改写加目录锁 + 原子落盘，多个 AI 客户端共用一个目录不丢更新，同毫秒 session 不再互相覆盖。
- **混沌验证**：新增 `npm run monkey:memory`（随机恶意输入 + 5 条不变量：不写出根目录 / 磁盘无密钥 / 手册 <120 行 / 计数=session 文件数 / brief 不抛错）。
- **软提示词改为"由任务自己决定记不记"**：不再要求每次运行都 `record`；只有确认或改变手册时才写，一次性试探可以不记并告知用户"未保存"。

---

## 0.6.0 / l9 — 2026-10-23

**网站记忆（Site memory）：让 AI 记住每个网站怎么操作，下次不用重新摸索**

- **新增 MCP 工具 `site_memory`**（第 17 个工具，纯宿主侧，不走浏览器）：
  `brief` 操作前取手册、`record` 操作后写回（入口/步骤/锚点/坑/成功判定 + 状态）、`status` 查看已记录内容。
  一次 `record` 完成"建档 + 补知识 + 记一行运行结果 + 推进状态"，不需要模型记住多条命令。
- **软提示词自动注入**：开启时，`initialize` 的 `instructions` 附带「先查手册 → 再动手 → 按增量写回」的规则。
  任何 MCP 客户端连上就能收到，**不需要给每个 AI 工具单独装 skill**；关闭时整段消失，开关是真实生效而不是装饰。
- **安装即带目录**：`agentlimb install` 默认在 `~/.agentlimb/memory` 生成知识库（`--memory-root` 自定义、`--no-memory` 跳过）；
  新增 `agentlimb memory` 命令查看位置与已记录站点。目录是纯 Markdown，且是合法的 `kb` 库布局，可与独立 CLI 共用。
- **侧栏设置新增「网站记忆」页**：开关、保存位置（可改、可复制）、已记录站点数/运行次数/最近日期、工作原理与收益说明、隐私边界。
  面板只做展示，配置写在宿主侧（`/api/memory`），避免"设置里一处、磁盘上一处"两份真相。
- **写入纪律内置**：单站一本手册（8 节固定结构，约 100 行）；只记操作知识，不记账号/密码/Cookie/Token/验证码，也不记站点数据；
  连续失败 2 次自动标 `stale`，下次先验锚点再照做。
- **性能边界**：`brief` 精确命中只读 1 个文件（433 站实测约 13ms，与库大小无关）；`sessions/` 不参与任何检索，
  记录再多也不会拖慢操作。可用 `kb stats` 自检。
- **测试**：新增 `tests/memory.test.mjs`（9 项，全套 91/91）；新增 `npm run smoke:memory` —— 真实模型（czen/hy3）跑通
  「安装 → 调 brief → 调 record → 独立读盘校验 → 新会话读回来 → 关掉开关后拒绝写入」，20/20 通过。
  `scripts/ai-onboarding-test.mjs` 也加了同样的两段（真模型写一次 → 新会话读回来），供浏览器链路一起验收。

---

## 0.5.7 / l8 — 2026-10-23

**全平台（macOS / Windows / Linux）与全类型智能体（IDE / 桌面 / 终端 CLI / 未来 Agent）配对提示词与通用性升级**

- **配对提示词新增 Fast Path（1 秒快速重连/切换）**：若当前会话工具列表中已加载 `agentlimb`（`ping`、`tabs_context`），直接跳过 Gate 0–2 进入 Gate 5（`ping` → `tabs_context` → `say`），无需重复查目录或读配置。
- **修复 Windows 下扩展 ID 路径哈希（UTF-16LE）与全平台浏览器 Profile 探测**：
  - Chromium 在 POSIX（macOS/Linux）下对路径 UTF-8 字节计算 SHA-256，而在 Windows 下对路径 UTF-16LE（`wchar_t`）字节计算 SHA-256。Gate 0 Step 2 的 `ID_FILTER` 现同时校验 UTF-8 与 UTF-16LE（含盘符大小写归一化），Windows PowerShell / Unix 均可精确反查源码目录。
  - Gate 0 Step 1 的 `PROFILE_LOOKUP` 扩展覆盖 macOS、Linux（含 Chromium / Snap / Brave / Edge）与 Windows（`%LOCALAPPDATA%` 下 Chrome / Canary / Chromium / Brave / Edge）的全部 Profile 目录，并对输出路径自动去重。
- **全格式 MCP 配置适配（JSON / JSONC / TOML / YAML / CLI 注册）**：Gate 1–2 明确兼容桌面软件、IDE 插件与终端 CLI 智能体（支持 `mcpServers` JSON、TOML `[mcp_servers.agentlimb]`、YAML、`servers`、`context_servers` 及 CLI `mcp add` 子命令）。
- **多智能体快速切换防死锁（`TASK_IDLE_MS = 15000`）**：修复长连接 MCP 客户端（如终端 CLI Agent、Cursor 等）在执行浏览器工具后若未调用 `say` 结束本轮，会导致 `taskChannels` 永久占锁、阻塞其他 AI 接手或侧栏手动切换的问题；工具执行完毕后空闲满 15 秒自动释放任务锁。
- **Windows 原子写入兼容与进程退出端口秒放**：`writeJson` 在 Windows `renameSync` 遇 `EPERM`/`EACCES` 时自动安全回退；`mcp-server.mjs` 监听 `stdin end/error`、`stdout error` 与 `SIGHUP`，终端关闭即刻释放桥接端口。

---

## 0.5.6 / l7 — 2026-10-23

**简化已配对侧边栏 UI：移除不等价的聊天输入框与「停止」按钮，专注展示连接状态与 AI 操作回复**

根因分析：AgentLimb 是 1 对多的通用 MCP stdio 服务端（`host/mcp-server.mjs`），在 MCP 协议中只能被动响应 AI 客户端发起的 `tools/call`，无法反向唤醒处于空闲态的 AI 客户端（且 WorkBuddy 等客户端会在单轮对话结束 1 秒后直接 `SIGTERM` 退出 MCP 子进程）。因此在侧栏保留聊天输入框与「发送 / 停止」按钮会造成「侧栏可等同于 AI 窗口主动发起任务或随时中断」的误解，导致用户在侧栏发消息苦等 60 秒超时。

改进：
- 已配对视图 `#state-paired` 隐藏输入框 `#chat-form` 与发送/停止按钮 `#btn-send`，只保留清晰的 AI 回复与状态流（`#chat-log`）及当前标签页提示（`#page-note`），引导用户直接在 AI 工具中下达浏览器指令。
- `syncChat()` 自动过滤历史遗留的超时系统提示（`AI 还没有回复…`）与未送达的旧用户气泡，只展示 AI 的操作回复与连接状态。

**对标 `claude-for-chrome-1.0.101` 优化浏览器控制 Harness**

- **`a11y-tree.js` 嵌套文本与无障碍名称提取**：修复 `<button><span>百度一下</span></button>`、`<a href="..."><span>贴吧</span></a>`、`<h2><span>标题</span></h2>` 及 `<label>` 因文本包裹在内层 `<span>` 中导致 `directText` 为空、`read_page` 输出无名节点且 `find` 无法匹配文字的问题；新增开放 Shadow DOM（`shadowRoot`）遍历、`<option selected>` 与 `placeholder` 属性标注，以及 `waitFor` 200ms 周期轮询兜底。
- **`debugger.js` CDP 自动重连与跨域缓冲清理**：`send()` 遇到页面跳转/渲染进程切换导致的 `"Debugger is not attached"` 时自动重新 attach 并重试一次；主框架跨域导航时自动清理旧域名的 console/network 缓冲。
- **`router.js` 截图自动隐藏光效、输入回车与裸域名补全**：`screenshot` 截图前自动隐藏 `#agentlimb-indicator` 橙色光圈与光标并在截图后恢复，避免污染视觉截图；`computer({ action: 'type' })` 遇到 `\n` 自动触发 `Enter` 按键提交搜索；`navigate` 与 `tab_new` 支持裸域名（如 `www.baidu.com`）自动补全 `https://`；补齐鼠标 `buttons` 位掩码与 `triple_click`。

---

## 0.5.5 / l6 — 2026-10-23

**修：顶栏直接显示当前连接 AI（不再弹下拉菜单）+ 配对列表同软件去重、最多保存最近 10 条**

真机报告：重连三次 WorkBuddy 后，顶栏下拉列表里出现三行「WorkBuddy AI · 已保存配对 · 离线」。

根因：客户端身份 id 存放在 `~/.agentlimb/client-<hash>.json`。这个目录一旦被重置
（重装、清理重配），id 就变，而软件名和 kind 不变——于是每次重连都多出一行。

改进：
- **顶栏不再弹下拉菜单**：左上角直接展示当前连接的 AI（如 `WorkBuddy AI · 已连接`），点击不再打开 `#manager-popover` 下拉列表，避免多余菜单干扰。
- **按软件去重 + 保存最近 10 条记录**：`visibleClients()` 按 `name + kind` 合并展示（在线身份优先，否则取最近配对）；存储最多保留最近 10 条记录（按 `pairedAt` 倒序，在线连接不淘汰）；「设置 → 已连接的 AI」中点「移除」会一并清理该软件的全部历史身份。

**修：连接完成后保持已连接聊天界面，不再跳回「复制连接提示词」**

真机报告：WorkBuddy 连上并打开百度（执行完 `ping` → `tab_new` → `tabs_context` → `say`）后，
右侧边栏过几秒又变回「复制连接提示词」首屏，看起来像自己断开了。

根因：WorkBuddy 等客户端按轮次（per-turn）启动 MCP stdio 子进程，本轮回复一结束（`stopReason: end_turn`）
就向 worker 发送 `SIGTERM`，导致 `mcp-server.mjs` 随轮次退出；原侧栏在 8 秒宽限期后只要检测不到活动 SSE 流，
就会隐藏聊天窗 `#state-paired` 并切回未配对首屏 `#state-unpaired`（「复制连接提示词」）。

改进：
- **一旦配对成功，除非用户主动在设置中「移除」断开，侧栏始终保持在已连接聊天视图（`#state-paired`）**，
  顶栏保持显示 `<AI 名称> · 已连接`，保留完整聊天记录（含跨轮次/重启恢复）。
- **轮次间隙仍可在侧栏直接发消息**：即使 AI 的单轮 MCP 子进程已退出，侧栏输入框保持可用，发出的消息会进入发送队列并写入聊天记录，在 AI 下一次调用工具时自动随结果送达。

**测试**：`npm test` 77/77 全绿；`npm run smoke:panel` 在**真实 Chrome** 中加载真实 `sidepanel.html` + `sidepanel.js` + `bridge-client.js`，端到端验证「三次重连合并为 1 个 WorkBuddy、点击顶栏不弹菜单、打开百度后 MCP 进程退出仍保持已连接聊天页、仅在主动移除后才回到复制提示词页」。

## 0.5.4 / l5 — 2026-10-23

**改：连接成功后 AI 自己知道**

真机接入时发现：配对和授权其实都成功了（重启后信任自动恢复），但 AI 不知道——
它还在跟用户走安装流程、要步骤。根因是**没有任何强信号在授权成功的那一刻到达 AI**：
扩展知道、侧栏显示着，但 AI 只能靠"碰运气调个工具"才发现。

现在有三层信号，任意一层就够：

1. **授权成功那一刻，宿主主动推一条 MCP 通知**（logger `agentlimb-status`，`CONNECTED` 开头，
   和普通桥接日志区分开），明确说"信任已保存、之后每次会话自动复用、调一次 ping 确认即可"。
2. **`ping` 的返回值自带连接证明**：除了 pong（端到端往返证据），还带
   `authorized` / `paired` / `pairedAt` / `client` / `extensionVersion` 和一句明确的下一步。
   一次调用就能完整回答"我连上了吗"。
3. **`ping` 的工具描述重写**：从"健康检查"改成"不确定是否连上、或用户问状态时，先调这个"。
   工具描述是 AI 选工具的主要依据，这句比任何文档都管用。

另外 `initialize` 的 instructions 重写，明确四件事：信任是持久的（重启自动恢复，永不需要重新配对）、
不确定或用户问状态就先 `ping`（别读安装文档、别跑 doctor、别重配）、ping 成功就说
"Connected" 然后停下、失败时各给一个动作。

**修**：`connectionStatus()` 引用了一个未导入的 `APP_BUILD`，在 ES module 里是 `ReferenceError`，
会连带把整个授权请求打挂。现在授权记录完成后才上报状态，且上报永不允许抛出。

**测试**：`npm test` 68 → 69/69。新增用例覆盖全部三层信号（instructions 措辞、授权通知、
ping 结果结构、重启后上报已保存配对）。

## 0.5.3 / l4 — 2026-10-23

**修：侧栏聊天永久卡死（真机接入时发现的死锁）**

- 在侧栏发消息后，如果 AI 当时空闲，面板会永远显示「等待回复」，输入框禁用，且无法切换 AI。
  根因：侧栏消息只能搭在 AI 的下一次工具结果上送达，AI 空闲时根本看不到；而「等待回复」
  这个状态同时锁了输入和控制权。
- 点「停止」后如果 AI 没有确认，会永远显示「已请求停止，等待 AI 确认…」。

现在聊天按「发件箱」对待，和「在 AI 自己的聊天框里打字」语义一致：

| 场景 | 之前 | 现在 |
| --- | --- | --- |
| 没等到回复 | 永久禁用输入 | 60 秒后自动解锁，并说明「消息已送到，AI 下次操作时会看到」 |
| 停止没被确认 | 永久卡住 | 20 秒后自动解锁，可以再发一次 |
| AI 正在操作时发消息 | 报错「AI busy」 | 排队，随下一次工具结果送达 |
| 断线后重连 | 聊天记录被清空、闪回未连接页 | 8 秒宽限期显示「正在重连…」，记录保留 |

**顺带修掉三个 bug**（都由新的猴子测试逼出来）：

- 控制权已经转移给另一个 AI 后，原 AI 掉线会让面板永远停在「正在操作」，且谁都不能切换 AI。
- 排队中的工具被丢弃时不再给宿主回结果，宿主的工具调用只能干等到自己的超时。
- 切换到有排队任务的 AI 时，排队的工作不会自动开始跑。

**改：连接提示词的启用顺序**

原来让 AI 先去「连接器 UI 点信任」，但多数软件只有重启后才会在列表里出现 MCP，
照着做只会看到空列表。现在改为：**先重启/重载 → 再看这个软件自己的 MCP 入口在哪里**，
并且明确要求 AI 按自己运行的环境报出确切位置，不套用别的产品的菜单路径。

**改：连接保持**：侧栏保温 20s → 10s，宿主心跳 15s → 10s。

**测试**：`npm test` 62 → 64/64；新增 `npm run monkey:panel`（侧栏聊天随机混沌 + 4 条不变量）。

## 0.5.2 / l3 — 2026-10-22

**改：配对速度（首次配对约 2 秒 → 约 0.27 秒）**

- 发现节奏改为自适应：什么都没连上时 300ms 扫一次（这就是首次配对延迟），已连上后 1000ms。
- 侧栏在等连接时每 250ms 主动唤醒一次扩展后台，解决 MV3 worker 睡眠期间「看不见新桥接」的问题。
- `/health` 不再每次同步读信任文件（那会阻塞宿主事件循环，包括它正在报告的那次握手）。
- 授权消息（GRANT）发送失败时改为重连重试，而不是显示一个假的「已连接」。

**改：删除配对确认页**，改为「复制提示词即授权」+ 30 分钟接入窗口（一次复制只授权一个 AI）。

**测试**：新增 `npm run bench`（9 场景配对速度基准）、`npm run monkey`（配对状态混沌 + 6 条不变量）。
