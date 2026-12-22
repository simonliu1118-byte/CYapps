# CYEnvelope cloud Worker

CYEnvelope 桌面程式的雲端端點，依 CYID consumer 標準（`../../CYCloudIdentity/docs/CONSUMER_INTEGRATION_STANDARD.md`）實作。目前只有**登入切片**：轉送 CY ID 的登入、工作階段確認與登出。Worker 不保存任何資料（沒有資料庫）；CY ID 的不透明工作階段字串由桌面程式放在記憶體，每個受保護請求都向 CY ID 重新確認。設計見 `../CY_ID_INTEGRATION.md`。

CY ID 只允許 Cloudflare Worker 以私有 Service Binding 呼叫，所以桌面程式不能直接連 CY ID；本 Worker 是 CY ID 在 CYEnvelope 的唯一 consumer。

## 端點

| 方法與路徑 | 說明 |
|---|---|
| `GET /v1/health` | `{ok, service:"cyenvelope-cloud", identityConfigured, accountPortalUrl}`；桌面程式綁定網址時用來確認 |
| `POST /v1/auth/login` | `{employeeNo, password}` → `{ok, principal, session:{token, expiresAt}, serverTime}` |
| `GET /v1/session` | `Authorization: Bearer <token>` → `{ok, principal, session:{expiresAt}, serverTime}` |
| `POST /v1/auth/logout` | 撤銷工作階段 → `{ok, loggedOut}` |

- `principal` 只含 `employeeNo`、`displayName`、`workspaceRole`（`SUPER_ADMIN`／`ADMIN`／`USER`）、`isIdentityAdmin`、`emailVerified`、`canAdminister`、`isSuperAdmin`；不傳 CY ID 內部識別碼與相容欄位。`canAdminister` 為 SUPER_ADMIN 或 ADMIN。
- 錯誤一律 `{ok:false, error:{code, message}}`，類別依標準 §15：`AUTH_REQUIRED`、`AUTH_INVALID`、`INVALID_LOGIN_REQUEST`、`LOGIN_FAILED`、`ACCESS_DENIED`、`LOGIN_RATE_LIMITED`（附 `Retry-After`）、`IDENTITY_UNAVAILABLE`（含未設定與回應不正確），另有 `FIRST_LOGIN_REQUIRED`（首次登入密碼只能用在 CY Web，不核發工作階段）。CY ID 的原文訊息不轉給使用者。
- 密碼依標準 §7 為 8–16 個 Unicode 字元；CY ID 的 principal 先驗證完整與一致（§4、§9）才接受；工作階段字串視為不透明。
- 回應不快取（`Cache-Control: no-store`），每個回應帶 `x-request-id`。密碼與工作階段字串不寫入記錄。

## 部署前提（由使用者在 Cloudflare／CY ID 端完成）

1. 在 CY ID 登錄 Application（建議識別碼 `CYENVELOPE`），為 Workspace 啟用，並對需要的員工開使用權。
2. 部署時以變數注入（不得進 Git）：`IDENTITY_WORKSPACE_ID`、`IDENTITY_APPLICATION_ID`（標準 §6）、選用的 `ACCOUNT_PORTAL_URL`（CY Web 網址，供「忘記密碼？」），以及 Service Binding `IDENTITY` 指向 CY ID Worker。範本見 `wrangler.template.jsonc`（只有 placeholder）。
3. 在桌面程式「設定」填入此 Worker 的 https 網址。

部署用的 workflow 與 secret 屬部署環境，尚未建立。

## 開發

~~~text
npm ci
npm run check   # 型別檢查
npm test        # 建置並執行 tests/*.test.mjs（以假的 IDENTITY binding 測試，不需網路）
~~~
