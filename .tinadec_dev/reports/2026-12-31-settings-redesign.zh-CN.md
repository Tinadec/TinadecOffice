# 设置中心全面重构验收报告（2026-12-31）

## 1. 范围与边界

- 目标仓库：`C:\git\agent\TinadecOffice`（主线 `main`），Desktop 渲染层 `apps/desktop`（Web 端复用同一渲染器）。非 `TinadecOfficePi`。
- 参考对象：Alma 设置中心（分组减法 / 搜索保留结果 / Row 对齐测试理念）、Tern（Row Kit + 内缩分隔线 + 同义词索引 + 非默认圆点）、Pi Roam（统一 Row Kit 网格、非默认来源小字、删除覆盖即恢复默认、条件显隐与 Advanced 智能展开）。
- 边界守护：
  - **冷启动分包收益**：设置页 16 个非默认分区改为 `defineAsyncComponent` 后，生产构建 `SettingsPage` 入口 chunk 从 **793.37 KB（gzip 196.46 KB）降至 53.87 KB（gzip 16.89 KB）**（减少约 93%），CSS 从 292.50 KB 降至 126.61 KB；其余分区按需独立分包，懒加载路径在真实 Electron 离屏验收中全部正常渲染。
- **未改动 Core / Gateway 后端逻辑**（用户工作树中已有的 Core 模型路由在途改动、`useModelCenter.ts`、`modelRouteEdits.ts`、`ModelScopeNotice.vue`、`ComposerCommandPanel.vue` 全部原样保留；五个 locale 文件用户新增的 3 行模型删除文案完整保留）。
  - 不虚构后端不存在的开关（全局代理、通知勿扰、快捷键改键、自动更新通道、遥测开关均未添加）。
  - 遵循 `DESIGN.md`、`docs/uie-visual-layer-spec.md`（外层双岛保留材质，内部继承 `--surface-*` 不叠模糊）、`docs/ui-copy-spec.zh-CN.md`（五语同步、CRLF、单双引号规则、19 个受钉键未触碰）。

## 2. 已落地改动摘要

### 2.1 外壳与信息架构（`SettingsPage.vue` + `src/settings/`）
- **5 个分组承载 17 个一级分区**（key 全部不变，`pageRequests` 深链零破坏）：
  - 偏好设置：常规、外观、交互
  - 模型与智能体：模型中心、智能体中心、记忆与上下文、工具
  - 伙伴与协作：伙伴、伙伴形象、智能体交流（TinaChat）、对等设备互联
  - 系统与连接：存储与配置、Web 与远程访问、归档与回收站
  - 账户与支持：个人、API 文档、关于
- **统一列宽**：表单类分区（`layout: 'form'`）统一 760px 居中列；工作台类分区（模型/智能体/工具/记忆/伙伴/对等/API 文档）保持流式宽度。修复了旧版 6 个分区居中 780px、Storage 独自 1180px 不居中左顶格导致的左右跳动。
- **吸顶页头 + 独立滚动**：页头显示当前分区名（不再在每块内容里重复大标题），内容滚动只在 `.settings-content-scroll` 内发生，切换分区重置滚动位置，保留 `model` / `agentCenter` 的 `useRecoverableRead` 惰性读与 `companions` 首次挂载后 `v-show` 保活。
- **分区组件异步分包**：除默认 `GeneralSection` 外全部 16 个分区改为 `defineAsyncComponent`，避免进入设置页一次性解析全部中心代码。
- **底部固定区**：「重新播放首次引导」+ 版本号 `v0.6.8`。

### 2.2 设置内搜索（内存索引，不预挂载所有分区 DOM）
- 索引来源统一：`navigation.ts` 分区 + `searchIndex.ts` 具体行锚点 + `toolBehaviorFields.ts` 自动派生的 45 个工具字段（中文/英文同义词、内部字段路径 `shell.timeout_ms` 一并可搜）。
- 匹配：多词 AND 子串匹配 + 精确/前缀/包含分级排序。
- 交互：`Ctrl/Cmd+F` 或 `/` 聚焦；`↑/↓` 循环导航、`Enter` 跳转、`Esc` 清空并 blur；点击结果**保留搜索框文字与结果列表**（连续调整多个相关项）。
- 深链落地闭环：跨分区切换 → 自动切到对应二级 tab（如工具 `behavior`）→ 自动展开 `SettingsAdvanced` → `scrollIntoView` → 2s `.sr-flash` 主色高亮脉冲。
- 全局快捷键：`Ctrl+,` / `⌘,`（`Mod+,`）在设置页挂载时注册，打开 `/settings` 并聚焦搜索框。
- Spotlight 设置项与导航统一由同一注册表派生，补齐了原先漏掉的 `storage`、`memoryContext`、`companions`、`webAccess`、`peers` 共 5 个分区直达项。

### 2.3 Row Kit（`src/settings/ui/`）
- `SettingsSection.vue`：15px/600 组标题，`padding: 0 16px` 与行内文字笔画左边缘精确对齐，右侧 `#actions` 承载状态徽标/操作。
- `SettingRow.vue`：13px/500 标签、`InfoTip` 按需披露说明、非默认圆点（左边缝绝对定位不占布局宽度）、非默认 hover/focus 显现 ↺ 单项重置、来源小字（仅自定义/来源有意义时显示）、条件子表单 `#below`、`disabledReason` / `error` 内联行。
- `SettingsAdvanced.vue`：会话态开合记忆，搜索/深链命中自动展开，`count` 角标提示折叠区内的自定义项数。
- 避开 Vapor 原语（`UiBadge`/`UiLabel`）在 classic `<Transition>` 下的互操作风险，标签/徽标使用原生元素 + token 样式。

### 2.4 新接线的真实设置项与存量 bug 修复
1. **工具「行为参数」表单**（`toolBehaviorFields.ts` + `ToolBehaviorPanel.vue`）：
   - 45 个字段覆盖 Shell、文件与搜索、Git、网页抓取、浏览器自动化、MCP 与技能，支持非默认圆点、↺ 删除覆盖恢复继承、数字范围校验（blur/Enter 提交，不写入非法中间值）。
   - 安全敏感项（`shell.allow_long_lived`、`git.allow_hooks`、`browser.allow_private_hosts`）默认收进 Advanced 折叠。
   - **稀疏覆盖语义**：在 `document.settings` 基底上只写被改字段、重置即删键并清空空父段，保留未展示字段不丢失；走原有 `saveToolSettingsDefaults`（不带 `project_id`）+ `If-Match` revision 与 Core 严格 Schema 校验。
   - 与高级 JSON 共享同一 `draft` 字符串，切换不丢草稿；工具中心切二级 tab 现已接入 `canLeave` 脏检查。
2. **伙伴胶囊样式与露出比例**（`GeneralSection.vue`）：接上此前主进程已有但渲染层零调用的 `saveCompanionCapsuleStyle`（`peek`/`grip`）与 `saveCompanionCapsuleReveal`（`10/50/100`）；`grip` 时条件隐藏露出比例；乐观更新 + 失败回滚（仅 Electron 显示）。
3. **Web 访问**（`webAccessForm.ts` + `WebAccessSection.vue`）：
   - 补 `session_ttl_seconds` 输入（范围 300–2,592,000 秒）。
   - `trust_proxy` 在「高级选项」中如实只读披露并附不可写原因（Gateway PUT schema 不接受 `trust_proxy`，不伪造可写开关）。
   - **修复严重 bug**：原先「注销全部 Web 会话」按钮调用 `saveSettings(true)` 会把当前表单里未保存的修改一起 PUT 覆盖线上配置；现在只提交 `{ revoke_existing_sessions: true }` 并先弹确认框。
   - 清除密码补确认框；OIDC 白名单与 Cloudflare 参数随总开关条件渲染；`WebAccessSection` 与 `GeneralSection` 未保存草稿均接入切分区/关窗/路由离开三处守卫。
4. **偏好保存失败假成功修复**（`useUiPreferences.ts`）：原先 `patchPreferences`/`replacePreferences` 失败静默返回乐观值，导致「恢复默认偏好」断网也弹成功 toast。现在失败回滚到写入前快照并记录 `lastWriteError`，`InteractionSection` 据此提示同步失败而非假成功。
5. **Storage 布局错位修复**：旧 `.storage-config` 2 列网格放了 4 个子项导致 label 与控件错行、按钮掉到左列，已改为标签-控件 2 列规整表单；目录详情与字节清理明细收进 `SettingsAdvanced`。

## 3. 验证结果

### 3.1 自动化测试与构建
- `vue-tsc --noEmit` 与 `bun run build`（生产构建）：**exit 0**。
- 新增专项测试：
  - `src/settings/navigation.test.ts`（17 分区分组完整性、Spotlight 同步、多词 AND 与排序、全部搜索 i18n 键在 zh-CN/en 存在且可匹配）
  - `src/settings/toolBehaviorFields.test.ts`（稀疏覆盖读写/删键/父段剪枝、保留兄弟字段、范围校验、敏感字段在 Advanced）
  - `src/settings/webAccessForm.test.ts`（`trust_proxy` 不进入 PUT body、注销只发 `revoke_existing_sessions`、TTL 夹紧、密码一致性）
  - `src/settings/settingsUi.test.ts`（Row 重置显隐、Advanced 深链展开、General 胶囊 IPC 与 `grip` 隐藏露出比例、偏好失败回滚）
- 定向回归（16 个文件 89 个用例：含 `i18nParity.test.ts`、`useUiPreferences`、`useModelCenter`、`CompanionSection`、`PeerDevicesSection` 等）全部通过。
- Electron 主进程 `appConfig.test.cjs` + `companionGeometry.test.cjs`：25/25 通过。

### 3.2 真实 Electron 离屏截图与像素测量
使用 `.tinadec_dev/evidence/2026-12-31-settings-redesign/`（真实 Vite 编译 `SettingsPage.vue` + 模拟只读 fixture HTTP + 仓库 Electron 离屏窗口）：
- **对齐实测**：常规页所有行标签左边缘坐标唯一（最终离屏窗口实测 X = 383，0 偏差），所有控件右边缘坐标唯一（X = 1110，0 偏差）；内容列宽 760px；1280px 与 880px 窗宽均无横向溢出；运行时 JS 错误为 0。
- **交互实测**：
  - 胶囊样式切到 `grip` 露出比例行消失，切回 `peek` 重新出现（断言通过）。
  - 搜索「超时」出 8 条结果替换分类树，点击结果跳转工具分区且**搜索词保留**（断言通过）。
  - 工具行为表单修改 `web.timeout_ms = 25000` 后出现非默认圆点，保存请求体为稀疏 `{ shell: { timeout_ms: 900000 }, search: { max_results: 100 }, web: { timeout_ms: 25000 } }`（断言通过，未污染未改字段）。
  - 「注销全部 Web 会话」确认后请求体精确为 `{ revoke_existing_sessions: true }`（断言通过）。
  - 跨分区搜索「重定向」从存储分区切到工具分区并定位到 `web.max_redirects` 行并触发 `.sr-flash` 高亮（断言通过）。
- 截图清单：`.tinadec_dev/evidence/2026-12-31-settings-redesign/*.png`。

## 4. 未覆盖 / 后续建议
- 未在带真实运行中 Core/Gateway 的完整应用窗口中实测（避免连接用户正在运行的实例并触发配置写入）；后端接口语义已通过源码核对与 fixture 模拟验证。
- `ModelCenterSection` / `AgentCenterSection` / `MemoryContextSection` / `PetsSection` / `PeerDevicesSection` 内部高度定制的工作台组件（画布、主从列表）未重写其内部样式，仅统一了外壳列宽、页头与间距；后续可按同一 Row Kit 逐步收编其内部零散设置表单。
