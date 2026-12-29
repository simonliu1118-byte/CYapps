# CYCloud Identity

CYCloud Identity（CYID）是志遠 Cloud App 共用的 Identity authority，負責 Workspace、Employee、Credential、Workspace Role、Identity Admin capability、Application Access、Session、Email verification、OTP、Recovery 與 Identity security audit。

各 consumer App 保留自己的 business data、module access 與 domain authorization。CY Web 是核心帳號管理 App；CYAccountingWeb（CYACCweb）與 CYInvoice 之後以同一 shared contract 接入。

## Active documentation map

為避免重複 handoff 與平行規格，active 文件只按下列職責維護：

1. `PROJECT_RULES.md` — **唯一 project-level 永久規則來源**。
2. `docs/CONSUMER_INTEGRATION_STANDARD.md` — **所有 CYID consumer 的唯一 shared technical integration standard**。
3. `CONSUMER_CONTRACT_VERSION` / `CONSUMER_MIN_COMPATIBLE_VERSION` — machine-readable consumer compatibility window。
4. `CONSUMER_SYNC_MANIFEST.json` — 跨 repository consumer 必須同步的 canonical contract package membership。
5. `docs/CONSUMER_CONTRACT_CHANGELOG.md` — consumer-visible contract revision history。
6. `docs/ROLE_AND_ACCESS_MODEL.md` — Workspace Role、Identity Admin、Application Access 與 lifecycle product contract。
7. `docs/AUTH_CONTRACT.md` — provider login/session/first-login/Email verification API contract。
8. `docs/UI_ACCESS.md` — account-management UI terminology、visible actions 與權限矩陣。
   - `docs/SHARED_ACCOUNT_MENU.md` — 共用帳號選單 `<cy-account-menu>` 的 API、CSP、版本政策（consumer 義務摘要在 standard §22）。
   - `docs/SHARED_SIDE_NAV.md` — 共用左邊目錄 `<cy-side-nav>` 的 API 與品牌區規則（consumer 義務摘要在 standard §23）。
9. `docs/ARCHITECTURE.md` — technical architecture、data/runtime ownership 與 migration boundary。
10. `docs/OTP_SECURITY.md` — OTP/security-policy contract。
11. `docs/EMAIL_OTP_BOOTSTRAP.md` — first Workspace bootstrap 專用流程。
12. `docs/DEVELOPMENT_DEPLOYMENT.md` — development deployment procedure。
13. `docs/consumers/CYACC_INTEGRATION_HANDOFF.md` — **只保存 CYACC 現況差異／遷移／app-specific acceptance**，不得重複 shared standard。
14. `TODO.md` — **唯一 current implementation status / next-work tracker**。

Implementation review evidence: `docs/COMPATIBILITY_REVIEW.md` records obsolete runtime paths, consumer retirement dependencies and the production provisioning replay risk. It is not a new rules/contract layer or a second progress tracker.

`migrations/` 與 current source 是 executable implementation evidence；已套用 migration 不重寫。

## Documentation discipline

- 不再在 active tree 維護 dated conversation handoff。需要追溯舊 checkpoint 時使用 Git history。
- `TODO.md` 不重複保存永久規則；contract 文件也不維護第二份進度表。
- Shared consumer rules/transport semantics 一律集中在 `docs/CONSUMER_INTEGRATION_STANDARD.md`；consumer-specific handoff 只記錄現況差異、遷移步驟、app-specific constraint 與 acceptance，不得複製 shared contract 成為平行規格。
- 跨 repository consumer 依 `CONSUMER_SYNC_MANIFEST.json` 保存 read-only contract mirror 並逐檔同步；同 repo consumer 直接讀 canonical files。
- 舊 Identity Group／Group-derived role 文件只屬歷史實作，不得作 forward authority。

## Public repository boundary

`CYapps` 是 Public repository。Public source 只保存 generic schema、contract、placeholder、adapter、deployment logic 與 synthetic test data。實際 Workspace／Employee／Email、Cloudflare resource IDs、provider targets、access matrices、API keys、OTP pepper、session／credential material 等都不得 commit。

## Cost mode

架構以可用免費額度為預設，不自動啟用付費方案。實際 quota、deployment state 與 rollout gate 只記錄在 `TODO.md`／deployment docs。

### 0.8.0 左邊目錄可自行排序

`<cy-side-nav>` 的分組可選 `sortable`：標題右邊多一顆小按鈕，按下後整列都能拖動，✓ 以 `cy-nav-reorder` 回報新順序，由 App 儲存。只有 CY Web「業務模組」使用。consumer contract 1.8.0（向下相容，最低 1.0.0）。無 migration。

### 0.7.0 帳號紀錄

新增 `GET /v1/admin/identity/account-log`：超級管理員由 CY Web 查看帳號的新增、修改、停用／啟用、刪除、App 權限、帳號管理員與超級管理員轉移，含操作人、對象與改前改後。恢復記錄新增／刪除帳號；紀錄保存當時的員工編號與姓名（migration `0011`）。不記錄密碼與 Email 內容。介面見 `docs/CONSUMER_INTEGRATION_STANDARD.md` §17.3。

### 0.6.0 共用左邊目錄元件

新增公開、免登入的 `GET /ui/side-nav/v1.js`：Web Component `<cy-side-nav>`（左邊目錄，手機為滑出選單）與 `<cy-nav-toggle>`（手機上方列的 ≡ 按鈕），以及 `GET /ui/theme-switch/v1.js`：`<cy-theme-switch>`（系統／淺色／深色切換，預設放在帳號選單旁，見 `docs/SHARED_THEME_SWITCH.md`）。所有網站共用，以 CY Web 為標準。目錄項目、路由與權限屬各 App；API 見 `docs/SHARED_SIDE_NAV.md`；consumer contract 1.6.0（向下相容，最低 1.0.0）。無 migration。

### 0.5.2 帳號選單：外觀列在最上面時不再多一條分隔線

App 沒有自己的選單項目時，「外觀」是第一列，上方的分隔線沒有作用，改為不顯示。無 API、contract 或 migration 變更。

### 0.5.1 帳號選單：提早設定的選單項目不再遺失、下拉選單改窄

App 在元件載入前就設定 `items` 時，該值會變成元素上的一般屬性而蓋過元件設定（CY Web 正式站只剩「登出」）；元件連線時改為接收提早設定的值。桌機下拉選單寬度改為與帳號按鈕同寬（最寬 260px）。無 API、contract 或 migration 變更。

### 0.5.0 共用帳號選單元件

新增公開、免登入的 `GET /ui/account-menu/v1.js`：framework-free Web Component `<cy-account-menu>`，所有 CYID consumer 右上角帳號選單共用（以 CY Web 為標準）。元件不碰 cookie／token／網路；選單項目與登出屬各 App。API、CSP 與版本政策見 `docs/SHARED_ACCOUNT_MENU.md`；consumer contract 1.5.0（向下相容，最低 1.0.0）。

### 0.4.3 入口顯示登入 Email

`session/resolve` 的 `principal` 對 core portal（CY Web）多選填 `email`（員工目前已驗證的登入 Email），讓入口顯示帳號綁定的 Email；其他 App 不會收到此欄位，無 migration（`AUTH_CONTRACT.md` §7）。

### 0.4.2 App 中文名稱與入口 App 清單

migration `0010` 新增 `applications.display_name_zh`（僅供顯示；英文 `display_name` 仍是系統名稱）。登記接口選填 `displayNameZh`；預覽回 `displayNameZh`；新增唯讀 `POST /v1/identity/sso/applications` 回目前員工可進入的 App 清單（名稱、中文名稱、`origin`）。consumer contract 1.3.0（向下相容，最低 1.0.0）。

### 0.4.1 單一登入預覽接口

新增唯讀 `POST /v1/identity/sso/handoff/preview`（只限 core account portal 帶自己的 Session）：回目標 App 名稱與 `access`（`allowed`／`denied`／`first_login_required`），讓 CY Web 確認畫面在按「前往」前顯示。不發碼、不寫資料或 Audit、不回回跳網址。無 migration；consumer contract 1.2.0（向下相容，最低 1.0.0）。

### 0.4.0 單一登入入口（第 1 階段：CYID）

新增 CY Web 單一登入入口的 provider 端：App 可登記一個 HTTPS 回跳網址（`applications.sso_return_url`，完整字串比對）；CY Web 以自己的 Session 呼叫 `POST /v1/identity/sso/handoff/issue` 取得 60 秒、單次、綁定 App 的交換碼；目標 App 以自己的 binding 呼叫 `POST /v1/identity/sso/handoff/redeem` 換成自己的新 Session（同 login）。兌換時重新檢查員工、Workspace、App、Application Access、憑證版本與入口 Session；失敗一律 `SSO_HANDOFF_INVALID` 並依 App 限制失敗次數；Audit 不含交換碼或 token。Migration `0009_sso_handoff.sql`；consumer contract 1.1.0（向下相容，最低 1.0.0）。設計見 `docs/SSO_PORTAL_DESIGN.md`，契約見 `docs/AUTH_CONTRACT.md` §13 與 `docs/CONSUMER_INTEGRATION_STANDARD.md` §21。尚未部署；CY Web（第 2 階段）未變更。

### 0.3.10 備份異常通知

新增選用的 private `ConsumerNotifications` RPC entrypoint，供程式背景備份檢查異常時通知目前超管。沿用既有 Email provider／Workspace 額度，不向 consumer 提供信箱或寄信憑證；固定通知內容、事件去重及冷卻由同一 provider 實作。契約見 consumer standard §20。既有登入、Email 驗證、Session 與 App Access 不變。

0.3.10 Build 1：正式部署 readiness 沿原 canonical portal／authority／Workspace／core App／health guard，consumer version 依官方 minimum..current 支援範圍判斷；不再把 backward-compatible 新能力誤當所有 consumer 必須同版。範圍外、宣告與實際 health 不一致仍拒絕。
