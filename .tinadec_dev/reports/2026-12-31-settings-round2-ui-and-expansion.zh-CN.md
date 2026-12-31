# 设置中心第二轮：UI 批注修复、分类扩充与登录问题记录

> 日期：2026-12-31 ｜ 仓库：`C:\git\agent\TinadecOffice`（主线，非 `TinadecOfficePi`）
> 用户本轮指令：① 修掉内嵌浏览器标注的 3 个 UI 问题；② 多增加设置项和分类；③ 登录问题按要求只记录现象，代码全部还原不动。

## 1. 三个 UI 批注的修复与实测结果

| 批注 | 原因 | 修复方式 | 1223×735 Electron 实测断言 |
|---|---|---|---|
| ① 顶栏重复（左侧「设置」+ 右侧「常规」），且右侧顶栏有颜色/模糊色块分割、破坏沉浸 | 右侧 `.settings-content` 有独立 `.settings-content-header`（吸顶 h2 条），且容器本身仍绑定 `settingsContentStyle`（毛玻璃模式下内联写入 `backdropFilter: blur(...)` 与半透明背景）及 `data-panel-effect` | 删除右侧 `<header class="settings-content-header">`；`.settings-content` 不再绑定任何材质内联样式或 `data-panel-effect`，`shell.css` 强制 `background: transparent !important; backdrop-filter: none !important; border: 0; box-shadow: none`。无自带 `<h2>` 的分区仅在文档流顶部渲染普通 `<h2 class="settings-page-title">`（`position: static`、无背景、非吸顶） | `rightHeaderCount: 0`；`contentBackground: rgba(0,0,0,0)`；`contentBackdropFilter: none`；`contentBorderWidth: 0px`；`h2Texts` 仅 1 个且 `position: static`；开启毛玻璃材质后依然 `bg: rgba(0,0,0,0), backdropFilter: none, inlineStyle: null` |
| ② 左侧「设置」旁常驻 `Ctrl+,` 字样无用 | `.settings-nav-header` 标题 + 快捷键提示 span 常驻显示 | 删除左侧「设置」标题文字与快捷键徽标，顶部只保留「返回按钮 + 搜索框」一行；删除搜索框内 `Ctrl+F` 字样；`Mod+,` 快捷键本身功能保留 | `navTopHasCtrlComma: false`，顶行文本为空（纯按钮 + 输入框 placeholder） |
| ③ 开启 Switch 后行首多出一个非默认小圆点 `.sr-dot` | 第一轮 Row Kit 设计为「非默认值圆点」，用户开关打开后即触发「非默认」 | 彻底删除 `SettingRow.vue` 中的圆点 DOM 和 `row-kit.css` 中的圆点样式；`modified` 仅保留行尾悬停/聚焦可见的 ↺ 恢复默认小按钮（仅政策表单类字段使用） | 打开「关闭窗口后保持运行」开关（`aria-checked="true"`）后实测 `rowHasDot: false` |

## 2. 分类与设置项扩充（17 → 26 个一级分类，5 → 6 个分组）

唯一注册表：`apps/desktop/src/settings/navigation.ts`；Spotlight 与 `pageRequests.ts` 自动同步。

- **偏好设置**（原有 3 + 新增 3）：常规、外观、交互、**编辑器与代码 (`editor`)**、**终端与 Shell (`terminal`)**、**快捷键 (`shortcuts`)**
- **模型与智能体**（原有 3）：模型中心、智能体中心、记忆与上下文
- **工具与权限**（新分组 `automation`，原有 1 + 新增 4）：工具、**工具行为 (`toolBehavior`)**、**权限与审批 (`permissions`)**、**运行与编排 (`runtimePolicy`)**、**上下文策略 (`contextPolicy`)**
- **伙伴与协作**（原有 4）：伙伴、伙伴形象、智能体交流、对等设备互联
- **系统与连接**（原有 3 + 新增 2）：存储与配置、Web 与远程访问、**日志与诊断 (`logging`)**、**更新与启动 (`updates`)**、归档与回收站
- **账户与支持**（原有 3）：个人、API 文档、关于

### 各新增分类真实数据来源（无虚构开关）

1. **编辑器与代码**（7 项）与 **终端与 Shell**（6 项）：`src/settings/preferences/editorTerminal.ts` 持久化到 `localStorage`，已真实接入所有实例并实时 `watch` 更新：
   - Monaco：`CodeViewer.vue`（字号/缩进/换行/缩略图/行号/空白字符/平滑滚动）、`PatchPreview.vue`（字号、model 缩进宽度）、`TomlDocumentPanel.vue`、`ToolJsonEditor.vue`。
   - xterm.js：`TerminalView.vue`（字号、回滚行数、光标闪烁、光标形状、行高）。
2. **权限与审批**（`runtime.toml [approval]`，4 主项 + 3 高级项）、**运行与编排**（`[spawn]`/`[scheduling]`/`[supervision]`/`[orchestration]`/`[tools]`，16 项）、**上下文策略**（`[context]`/`[memory]`/`[triggers]`，21 项）、**日志与诊断**（`logging.toml [logging]`，2 项）：
   - 统一走 `PolicyFormSection.vue` + `tomlDocumentForm.ts` + `runtimePolicyFields.ts`。
   - 保存调用 Core `/validate`（`RuntimeConfigurationDocumentValidator` 完整校验所有约束）+ `If-Match` content-hash CAS `PUT`。
   - **最小差异 TOML 改写**（`buildMinimalTomlDocument`）：表已存在时只写用户改过的键，注释、内联注释、未改字段与自定义数组原样保留；可选表（如 `[approval]`）整表缺失时 Core 会切换到宿主回退（`enabled=false, max_per_run=5`），此时首次建表原子写入全部草稿字段，防止未写的 `human_only_tools` 变成 `[]` 绕过 shell/git_push 人工审批。**安全默认值严格对齐 Core 的 15 项 `DefaultHumanOnlyTools`（含全部 `browser_*` 交互工具）与 12 项 `DefaultDelegationBlockedTools`**，保证首次建表后浏览器点击/输入/滚动等工具仍必须人工确认。
   - **显示值忠于 Core 生效值**：文件值 → `loaderDefault`（表存在但键缺失时 Core 的代码回退值，如 `recent_message_limit=24`）→ 兼容旧键（`memory.candidate_only=true` 映射为 `evolution_mode=candidate_only`）→ `tableAbsentValue`（表整体缺失时宿主默认，如 `TriggersPolicy.Disabled`、`AutoApproveOptions`）。行尾的 ↺ 按钮恢复出厂基线值，不会误删其它安全字段。
   - 跨字段校验：`triggers.context_token_threshold < context.default_token_budget`、`total_bytes >= rotation_bytes >= 4096`。
   - 支持离开分区/搜索跳转时的脏草稿确认弹窗（已接入 `canLeaveActiveSection()`）。
3. **工具行为**（`toolBehavior`）：原有 45 个工具字段（Shell、文件搜索、Git、Web、浏览器、MCP 技能）独立成一级入口，写用户级共享默认（`If-Match` revision）；「编辑 JSON」按钮在本页内切换为带 Schema 校验的 Monaco JSON 编辑器（复用 `ToolJsonEditor.vue`），编辑的是同一份草稿，不会跨页丢失上下文。
4. **快捷键**（`shortcuts`）：只列代码里真实绑定的快捷键（`Mod+,`、`Mod+K`、`Mod+F`、`/`、`Esc`、上下键、`Enter`、`Mod+S` JSON 保存、终端面板 `Ctrl+Shift+T`/`Ctrl+W`/`Ctrl+Tab`/`Ctrl+\``），支持关键字过滤，不伪造改键功能。
5. **更新与启动**（`updates`）：接 `window.tinadec.updater`（检查/下载/重启安装，字段严格按 `UpdaterState` 的 `state/version/error/percent`）与 `restartApp`、`revealInFolder`（定位 `desktop.toml` 与用户存储根目录）。

## 3. 顺带修复的两个真实配置写入问题

1. **Gateway 拒绝 `localhost:5173` 页面的跨源写请求（403 `csrf_origin_mismatch`）**
   - 现象：用户在内嵌浏览器打开 `http://localhost:5173/#/settings`，`api.ts` 默认请求 `http://127.0.0.1:48730`，浏览器报 `sec-fetch-site: cross-site`（因 `localhost` ≠ `127.0.0.1`），被 `isSameOriginForMutation` 中先于回环白名单执行的 `sec-fetch-site` 检查直接拒绝，导致所有配置保存按钮都报错失败。
   - 修复（`TinadecGateway/src/webAuth.ts`）：把「回环主机 + Vite 开发端口（5173/5174）↔ 回环 Gateway」白名单检查移到 `sec-fetch-site` 拦截之前；非回环 origin（如 `https://evil.example`）和非 Vite 端口的本机网页依然拒绝。补充了 `webAuth.test.ts` 回归断言，Gateway `bun test ./src` **152 全通过**。
2. **PolicyForm 数字输入框未失焦时保存按钮禁用**
   - 已改为未提交的本地数字草稿也计入 dirty（点保存时先 `commitNumber` 再生成 TOML），并隐藏了数字输入框原生白色步进器小方块（`row-kit.css`）。

## 4. Lincube 账号登录：现象与根因记录（未改代码）

**按要求：本轮登录相关的所有代码改动已全部还原（`git checkout` / 精确撤回到 HEAD），只保留现象文档：**
- 详细记录文档：`.tinadec_dev/reports/2026-12-31-lincube-login-findings.zh-CN.md`
- 核心根因摘要（均已实测）：
  1. **安装版 ClientId 已失效**：`C:\Program Files\TinadecOffice\resources\runtime\core\appsettings.json` 仍是旧 `ClientId ac16c2d6l7yhw4j4ch5wr`，实测 Logto 返回 `400 oidc.invalid_client`；源码 `TinadecCore/Api/appsettings.json` 已是正式 `d6sjklhxfnfoosgsvsmlm`（带 PKCE 实测 303 → `/sign-in?app_id=d6sjklhxfnfoosgsvsmlm`，能正常进登录/注册页）。
  2. **用户级环境变量残留 `TinadecOidc__ClientSecret`（32 位，注册表 `HKCU\Environment`）**：使 Core 在换 token 时发送旧客户端的 `Basic` 密钥，而正式 Lincube 登录是 PKCE 公共客户端，会被拒绝导致 `401 oidc_exchange_failed`。
  3. **旧 GitHub 中转已下线**：若配置了 `DenvOfficialUrl` / `DENV_OFFICIAL_URL` 非空，Core 会拼 `https://denv.lincube.top/api/v1/auth/github/start`，实测返回 `503 github_auth_not_configured`。
  4. **网关与浏览器限制**：Gateway `/auth/begin` 代理漏拼 query 参数；非 Electron 浏览器直接调 `/auth/*` 被 host-control 403；Logto 当前应用只白名单了 `http://127.0.0.1:48730/auth/callback` 与 `http://127.0.0.1:5173/auth/callback`（`localhost` 或自定义路径会 400）。

## 5. 测试与验证汇总

- `bun run build`（含 `vue-tsc --noEmit`）：通过，SettingsPage 主 chunk 保持异步分包（59.86 KB）。
- Vitest 定向 8 个测试文件：**41/41 通过**（`i18nParity`、`navigation`、`policyForms`、`settingsUi`、`toolBehaviorFields`、`webAccessForm`、`settingsColdStart`、`settingsNavigation`）。
- Gateway `bun test ./src`：**152/152 通过**。
- 隔离开发栈（Core 48731 + Gateway 48730 + Vite 5173，存储根目录为 `.tinadec_dev/qa-profile-r2` 副本，**未改动用户 `~/.tinadec` 任何文件**）：
  - 用户内置浏览器 `http://localhost:5173/#/settings` 已实测加载并保留运行。
  - 在浏览器实测了：权限与审批真实读盘与保存写盘（`[approval]` 正确原子追加、`human_only_tools` 完整保留、注释未破坏）、上下文策略读取旧 `candidate_only=true` 显示「候选审批」、跨字段阈值校验拦截写入、未保存更改切换分区/搜索跳转弹确认框、搜索定位高亮、快捷键/编辑器/日志/工具行为渲染。
- 1223×735 Electron 截图证据：`.tinadec_dev/evidence/2026-12-31-settings-round2/`（8 张 PNG + `assertions.json`）。

## 6. 如何停止本轮为验证启动的隔离服务

验证结束后，若要关闭我们拉起的隔离 Core / Gateway / Vite（端口 48731 / 48730 / 5173），可执行：
读取 `.tinadec_dev/reports/settings-r2-qa-logs/pids.json` 和 `core-pid.json` 中的 PID 后结束对应进程（它们全部使用 `.tinadec_dev/qa-profile-r2` 目录，与系统其他进程无关）。保留它们运行时，你的内嵌浏览器 `http://localhost:5173/#/settings` 可继续直接浏览新设置页。
