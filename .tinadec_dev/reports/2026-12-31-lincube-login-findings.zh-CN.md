# Lincube 账号登录问题：现象与根因记录（本轮不改代码）

> 按用户要求：本轮只修 UI 并扩充分类/设置项；登录问题仅记录现象与已核实根因，**登录相关代码已全部还原到 HEAD，未做任何修改**。
> 记录时间：2026-12-31。文中所有密钥、ClientSecret 值均不记录明文，只记录长度与存在性。

## 1. 用户反馈的现象

- 位置：设置 → 个人（`PersonalSection.vue`）→ 按钮「使用 GitHub 登录 / 注册」（`settings.personalLogin`）。
- 现象：点击后跳转的链接报错，没有进入正常的登录 / 注册页面。
- 业务事实：该登录接口正式名称是 **Lincube 账号**，认证服务是 **Logto**（`https://auth.lincube.top/oidc`），应当进入正常的登录/注册页。

## 2. 实测核实到的链路事实（只读探测）

### 2.1 当前链路怎么走

`PersonalSection.toggleLogin` → `src/lib/auth.ts` 的 `auth.login()` → Electron `window.tinadec.openLogin()`（`electron/auth.cjs`）→ `GET <Gateway>/auth/begin`（`http://127.0.0.1:48730/auth/begin`）→ Core `AuthEndpoints.BeginAsync`（`GET /auth/begin`）→ `OidcClient.BuildAuthorizationUrlAsync`：

- 若 `TinadecOidcOptions.IsDenvOfficialMode == true`（即 `DenvOfficialUrl` 和 `RedirectUri` 都非空）：
  拼出的授权链接是 **`{DenvOfficialUrl}/api/v1/auth/github/start?intent=desktop_login&return_to=...`**（旧 GitHub 中转，不是 Logto！）。
- 否则走标准 OIDC：
  `{Authority}/auth?response_type=code&client_id=...&redirect_uri=...&scope=openid%20profile%20email%20offline_access&state=...&nonce=...&resource=...&code_challenge=...&code_challenge_method=S256`。

之后流程：`shell.openExternal(authorizeUrl)` 打开系统浏览器 → Logto 回调 `http://127.0.0.1:48730/auth/callback`（Core `CallbackAsync` 换 code、建 Core session、写 `CompleteLogin(state, session)`）→ Electron 轮询 `/auth/check?state=...` 拿一次性 session token（`CheckLogin` 首次读取即删除）→ `/auth/me` 取昵称头像。

### 2.2 三个已实证会导致跳转报错 / 登录失败的根因

1. **旧 GitHub 中转地址已下线（503）**
   - 实测 `https://denv.lincube.top/api/v1/auth/github/start` 返回 **503 `github_auth_not_configured`**。
   - 只要 `DenvOfficialUrl` 非空（来自 `appsettings` 的 `TinadecOidc:DenvOfficialUrl`、`DenvOfficialUrl` 配置或环境变量 `DENV_OFFICIAL_URL`；`AuthServiceExtensions.PostConfigure` 原本会把非空 `DENV_OFFICIAL_URL` 写进 `opts.DenvOfficialUrl`），`IsDenvOfficialMode` 就优先走这条旧中转，而不是 Logto 授权端点。

2. **安装版 Core 配置的 ClientId 已失效（400 `oidc.invalid_client`）**
   - 本机安装版 `C:\Program Files\TinadecOffice\resources\runtime\core\appsettings.json` 里：
     - `Authority = https://auth.lincube.top/oidc`
     - `ClientId = ac16c2d6l7yhw4j4ch5wr`（旧客户端）
     - `RedirectUri = http://127.0.0.1:48730/auth/callback`
   - 实测用 `ac16c2d6l7yhw4j4ch5wr` 请求 `https://auth.lincube.top/oidc/auth?...` → **400 `oidc.invalid_client`**。
   - 仓库源码 `TinadecCore/Api/appsettings.json`（及 `bin/Debug/net11.0/appsettings.json`）已是新的正式 ClientId **`d6sjklhxfnfoosgsvsmlm`**。

3. **用户级持久环境变量残留 `TinadecOidc__ClientSecret`（32 位）**
   - 注册表 `HKCU\Environment`（User 作用域）存在 `TinadecOidc__ClientSecret`（长度 32）；`DENV_OFFICIAL_URL` / `TinadecOidc__ClientId` / `TinadecOidc__Authority` 在 User/Machine 作用域均未设置。
   - `OidcClient.ExchangeAsync` / `RefreshAsync` 逻辑：只要 `ClientSecret` 非空，就向 Logto token 端点发 `Authorization: Basic base64(clientId:clientSecret)`；而当前正式客户端是 **Native PKCE 公共客户端**（不应带 Basic secret），带旧 secret 换 token 会被 Logto 拒绝（`invalid_client`），表现为回调后换 token 失败（`401 oidc_exchange_failed`）。
   - 另外 `TinadecOidc__*` 环境变量优先级高于 `appsettings.json`：如果以后有人在环境里设了 `TinadecOidc__ClientId` 指向旧客户端，也会覆盖新配置。

### 2.3 其他代码层隐患（顺带核实）

- **`/auth/begin` 返回字段名**：
  - `AuthEndpoints.cs:86` 写的是 `Results.Json(new { authorizeUrl = url, state = login.State })`。由于 `AddTinadecCoreHttp` 配置了 `JsonNamingPolicy.SnakeCaseLower`（`ConfigureHttpJsonOptions` 对 Minimal API `Results.Json` 生效），线上实际输出是 **`authorize_url`**（`auth.cjs` 原本只读 `authorize_url` 与此一致；`AuthEndpoints.cs` 顶部注释和 `auth.cjs` 注释里写的 `authorizeUrl` 已过时）。后续若改这里，务必同时兼容 `authorize_url` 和 `authorizeUrl`（`officialOidc.ts` 的 `beginCoreOidcLogin` 就是这样兼容的）。
- **Gateway 透传遗漏**：
  - `TinadecGateway/src/index.ts` 的 `/auth/begin` 代理写的是 `proxyRaw('/auth/begin', ...)`，**丢了 `new URL(request.url).search`**（`/auth/login`、`/auth/callback`、`/auth/check` 都拼了 search，只有 `/auth/begin` 没拼），任何 query 参数（如 `redirect_uri` / `mode` / `return_to`）都会被吞掉。
  - Gateway 的 `/auth/*` 受 `index.ts:452` 保护：非 `electron_host` 直接 403；Core 侧 `StorageScopeHttpExtensions` 也要求除 `GET /auth/callback` 外的所有 `/auth/*` 必须带 `X-Tinadec-Host-Control`（等于 `TINADEC_HOST_CONTROL_TOKEN`）。因此**网页浏览器（无 Electron 桥）直接 `fetch('/auth/begin')` 或访问 Gateway `/auth/login` 目前会 403**，而且纯浏览器下 `webShim.openLogin` 是 `async () => null`（点了完全没反应）。
- **Web / 内嵌浏览器登录的回调地址白名单限制**（实测 Logto `https://auth.lincube.top/oidc/auth`）：
  - `client_id=d6sjklhxfnfoosgsvsmlm`（带正确 PKCE S256 challenge）下：
    - `redirect_uri=http://127.0.0.1:48730/auth/callback` → **303 `/sign-in?app_id=d6sjklhxfnfoosgsvsmlm`（正常进入登录页）**
    - `redirect_uri=http://127.0.0.1:5173/auth/callback` → **303 `/sign-in?...`（也已注册，正常）**
    - 带不带 `resource=https://denv.lincube.top/api` 均 **303**（Resource 配置没问题）。
    - `redirect_uri=http://localhost:5173/...`、`http://localhost:48730/...`、任意 `/api/v1/web-auth/.../callback` 路径 → **400（未在 Logto 白名单）**。
  - 结论：Logto 原生应用 `d6sjklhxfnfoosgsvsmlm` 当前只认 `127.0.0.1` 下的 `/auth/callback`（端口 48730 与 5173），**不认 `localhost`、不认自定义路径**。Web 端若要接登录，必须复用这两个已注册回调，且 Cookie 作用域要注意 `localhost` 与 `127.0.0.1` 不共享。

## 3. 正确的登录页长什么样（验证基线）

正确配置下（`ClientId = d6sjklhxfnfoosgsvsmlm`、`ClientSecret` 为空、`DenvOfficialUrl` 为空、`RedirectUri = http://127.0.0.1:48730/auth/callback`），Core 生成的 `authorize_url` 形如：

```
https://auth.lincube.top/oidc/auth?response_type=code&client_id=d6sjklhxfnfoosgsvsmlm&redirect_uri=http%3A%2F%2F127.0.0.1%3A48730%2Fauth%2Fcallback&scope=openid%20profile%20email%20offline_access&state=...&nonce=...&resource=https%3A%2F%2Fdenv.lincube.top%2Fapi&code_challenge=...&code_challenge_method=S256
```

请求它返回 **303 → `/sign-in?app_id=d6sjklhxfnfoosgsvsmlm`**，即 Lincube 账号（Logto）的正常登录/注册页。

## 4. 后续正式修登录时的建议清单（供下一轮参考）

1. 文案：「使用 GitHub 登录 / 注册」改为「登录 Lincube 账号 / 注册」（五语同步；页面内残留的「Logto 账号」说明统一改称「Lincube 账号」）。
2. 升级/同步安装版与运行目录的 `appsettings.json`（`ClientId` 从旧的 `ac16c2d6l7yhw4j4ch5wr` 更新为 `d6sjklhxfnfoosgsvsmlm`）。
3. Core 在 `Authority` 指向官方 `auth.lincube.top` 时忽略/清空遗留的 `DenvOfficialUrl` 与非显式声明的 `ClientSecret`（避免 `HKCU\Environment` 里 32 位旧 secret 触发 Basic 认证）；不擅自删除用户系统环境变量。
4. Gateway `/auth/begin` 补上 `new URL(request.url).search`。
5. 若要求浏览器（非 Electron，如用户内嵌浏览器 `http://localhost:5173/#/settings`）点击也能登录：需要注意 Logto 只注册了 `http://127.0.0.1:5173/auth/callback` 和 `http://127.0.0.1:48730/auth/callback`，且 `/auth/*` 有 host-control 保护，不能简单把 `/auth/begin` 无保护公开；推荐用「原页面持有 state + 轮询完成状态 + Gateway 用 host-control 换 HttpOnly 会话」或「注册回调后一次性 ticket 回原 origin」方案，并加 CSRF/回环校验。
