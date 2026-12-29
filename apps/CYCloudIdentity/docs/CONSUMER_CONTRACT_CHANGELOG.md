# CYID Consumer Contract Changelog

This changelog tracks consumer-visible CYCloud Identity contract revisions. It is a technical compatibility record, not a fourth permanent-rule layer.

## 1.8.0 — 2026-12-30

CYID Consumer Impact: **BACKWARD_COMPATIBLE**. `<cy-side-nav>` 的分組新增選用屬性 `sortable` 與事件 `cy-nav-reorder`，讓使用者自行排序該分組（consumer standard §23）。只有 CY Web「業務模組」使用；沒設的 consumer 外觀與行為不變，不需變更。Provider 0.8.0，無 migration。既有欄位與接口不變；最低相容版本維持 1.0.0。CY Web 須同步 canonical 鏡像。

## 1.7.0 — 2026-12-28

CYID Consumer Impact: **BACKWARD_COMPATIBLE**. 新增唯讀「帳號紀錄」`GET /v1/admin/identity/account-log`（consumer standard §17.3）：只限目前超級管理員透過 core account portal 讀取誰在何時對哪個帳號做了什麼；可依動作、期間、員工編號／姓名篩選並分頁。恢復記錄新增／刪除帳號（自 1.0.5 起暫停），員工資料、App 權限與帳號管理員的異動記下改前改後，只改啟用狀態時事件類型為 `employee_status_updated`；紀錄保存當時的員工編號與姓名，帳號刪除後仍可辨識。不記錄也不回傳密碼、Email 內容、交換碼或 token。Provider 0.7.0，migration `0011_account_audit_log.sql`（新增可空欄位、觸發器與索引）。既有欄位與接口不變；未採用的 consumer 不需變更；最低相容版本維持 1.0.0。CY Web 須同步 canonical 鏡像；provider 部署 0.7.0 之前，此接口回 404。

## 1.6.0 — 2026-12-27

CYID Consumer Impact: **BACKWARD_COMPATIBLE**. 新增共用左邊目錄 Web Component `<cy-side-nav>` 與手機 ≡ 按鈕 `<cy-nav-toggle>`，由 CYID 以公開、免登入的 `GET /ui/side-nav/v1.js` 提供（標頭、版本與同源轉送規則同 §22）。有左邊目錄的網頁 App 應改用此元件（consumer standard §23；API 見 CYID `docs/SHARED_SIDE_NAV.md`）。目錄項目、路由與權限屬各 App。新增共用深淺色切換 `<cy-theme-switch>`（`GET /ui/theme-switch/v1.js`，standard §24），預設放在 `<cy-account-menu>` 的 `appearance` slot；帳號選單因此在電腦版把它顯示在按鈕左邊，原本放其他元素的 consumer 行為不變。Provider 0.6.0，無 migration。既有欄位與接口不變；未採用的 consumer 不需變更；最低相容版本維持 1.0.0。CY Web 須同步 canonical 鏡像。

## 1.5.0 — 2026-12-21

CYID Consumer Impact: **BACKWARD_COMPATIBLE**. 新增共用帳號選單 Web Component `<cy-account-menu>`，由 CYID 以公開、免登入、帶 CORS 的 `GET /ui/account-menu/v1.js` 提供（`Cache-Control: public, max-age=300`；大版本入路徑，同路徑只做向下相容新增）。網頁 App 右上角帳號選單應改用此元件而非複製程式碼（consumer standard §22；API 見 CYID `docs/SHARED_ACCOUNT_MENU.md`）。元件只負責畫面，不碰 cookie／token／網路；顏色、字級、圓角鎖定、各網站不得變更；選單項目與登出屬各 App。Consumer 以 `IDENTITY` service binding 同源轉送為 `/_cyid/ui/account-menu/v1.js`，CSP 維持 `script-src 'self'`，CYID 位址不出現在頁面。Provider 0.5.0，無 migration。既有欄位與接口不變；未採用的 consumer 不需變更；最低相容版本維持 1.0.0。CY Web 須同步 canonical 鏡像。

## 1.4.0 — 2026-11-25

CYID Consumer Impact: **BACKWARD_COMPATIBLE**. `POST /v1/identity/session/resolve` 的 `principal` 新增選填 `email`（字串，員工目前已驗證的登入 Email）。**只有 core account portal（CY Web）以自己的 Session 呼叫時才會出現**；其他 App 的回應與 1.3.0 完全相同（沒有 `email` 鍵）；員工沒有已驗證 Email 時也省略該鍵。見 `AUTH_CONTRACT.md` §2、§7。Provider 0.4.3，無 migration。既有欄位與接口不變；未採用的 consumer 不需變更；最低相容版本維持 1.0.0。CY Web 須同步 canonical 鏡像（CY Web 已將 `principal.email` 視為選填字串，長度上限 320）。

## 1.3.0 — 2026-11-23

CYID Consumer Impact: **BACKWARD_COMPATIBLE**. 新增 App 中文名稱（僅供顯示）與入口 App 清單：§17.1 登記接口選填 `displayNameZh`（字串＝設定、`null`＝清除、省略＝不變；`400 INVALID_APPLICATION_ZH_NAME`、`409 APPLICATION_SHARED_ACROSS_WORKSPACES`；Audit `application_zh_name_updated`）、回應 `application.displayNameZh`、管理 snapshot `applications[].display_name_zh`；預覽回應 `application.displayNameZh`；新增唯讀 `POST /v1/identity/sso/applications`（只限入口，回目前員工可進入且已登記回跳網址的 App：`applicationId`、`displayName`、`displayNameZh`、`origin`）。見 `AUTH_CONTRACT.md` §13.2.2、consumer standard §17.1／§21。Provider 0.4.2，migration `0010_application_localized_name.sql`（新增可空欄位）。既有欄位與接口不變；未採用的 consumer 不需變更；最低相容版本維持 1.0.0。CY Web 須同步 canonical 鏡像；provider 部署 0.4.2 之前，入口須將清單接口的 404 視為空清單、名稱退回英文。

## 1.2.0 — 2026-11-23

CYID Consumer Impact: **BACKWARD_COMPATIBLE**. 單一登入入口新增唯讀預覽 `POST /v1/identity/sso/handoff/preview`（只限 core account portal 帶自己的 Session；`AUTH_CONTRACT.md` §13.2.1、consumer standard §21.2）：body 只有 `applicationId`，回 `{application:{applicationId,displayName}, access}`，`access` 為 `allowed`／`denied`／`first_login_required`；不發碼、不寫資料或 Audit、不回回跳網址。讓入口確認畫面能在按「前往」前顯示 App 名稱與可否進入。Provider 0.4.1，無 migration。既有 issue／redeem 與其他接口不變；未採用的 consumer 不需變更；最低相容版本維持 1.0.0。CY Web 須同步 canonical 鏡像（`CONSUMER_SYNC_MANIFEST.json`）；在 provider 部署 0.4.1 之前，入口須對預覽的 404 退回只顯示 App ID。

## 1.1.0 — 2026-11-19

CYID Consumer Impact: **BACKWARD_COMPATIBLE**. 新增選用的單一登入入口（§21，`AUTH_CONTRACT.md` §13，設計 `SSO_PORTAL_DESIGN.md` 第 1 階段）：`POST /v1/identity/sso/handoff/issue`（只限 core account portal 帶自己的 Session）與 `POST /v1/identity/sso/handoff/redeem`（目標 App 以自己的 binding 兌換成新的 App Session，回應形狀同 login）。交換碼 32 bytes、只存 SHA-256、60 秒、單次、綁定 App；兌換時重新檢查員工、Workspace、App、Application Access、憑證版本與入口 Session；所有兌換失敗一律 `SSO_HANDOFF_INVALID`，失敗次數依 App 限制。§17.1 登記接口新增選填 `ssoReturnUrl`（https、網域、無帳密／port／query／fragment，正規化儲存、完整字串比對），回應與管理 snapshot 新增對應欄位，新錯誤碼 `INVALID_SSO_RETURN_URL`、`SSO_RETURN_URL_SHARED_APPLICATION`。Provider 0.4.0 新增 migration `0009_sso_handoff.sql`。未採用的 consumer 不需變更；最低相容版本維持 1.0.0。CY Web 須同步 canonical 鏡像（`CONSUMER_SYNC_MANIFEST.json`）後才進行第 2 階段。

## 1.0.6 — 2026-10-15

CYID Consumer Impact: **BACKWARD_COMPATIBLE**. Add optional private `ConsumerNotifications.notifySuperAdmin` RPC (§20) for fixed generic backup-health alerts. Current Super Admin recipient resolution, Email transport and budgets stay provider-owned; backup/incident state stays app-owned. No public route, arbitrary recipient/body, Session, permission grant or business-data storage is added. Provider 0.3.10 introduces a bounded delivery slot migration; existing consumers and minimum 1.0.0 remain supported.

## 1.0.5 — 2026-10-15

CYID Consumer Impact: **BACKWARD_COMPATIBLE**. Add optional admin snapshot testing-account deletion capability and temporary core Super Admin deletion of verified non-self/non-Super-Admin Employees through the existing DELETE route (§17.2). Create/delete lifecycle audit is temporarily suppressed as explicitly requested; other audit and existing history remain. Existing pending-only consumers and all login/resolve/logout contracts remain supported; minimum stays 1.0.0. Provider source 0.3.9 includes the existing 0.3.8 clickable Email template and correct serviceVersion declaration. Actual deployment/Email acceptance and restoration before first business release are tracked in project TODO.

## 1.0.4 — 2026-10-12

Consumer Impact: **BACKWARD_COMPATIBLE**. Add optional core-portal Super Admin application registration/enablement (§17.1). The current authenticated Workspace is retained; catalog collisions/global disablement/core application changes fail closed. Transactional current-authority checks and audit cover registration, with no automatic Employee grants, new Workspace, business-data mutation or bootstrap replay. Provider source is 0.3.7 Build 0; minimum remains 1.0.0. Existing Fetcher/RPC consumers need no changes. CY Web must synchronize canonical mirrors and adopt 1.0.4 before exposing the new operation; actual development registration, consumer bindings and production approval remain separate gates.

## 1.0.3 — 2026-10-10

Consumer Impact: **BACKWARD_COMPATIBLE**. Add the optional named private `ConsumerAuthoritySync.invalidateCache` RPC capability described in the canonical standard §11.1. It only invalidates supplied subordinate cache descriptions against current indexed authority; no positive grant, verifier export, Session, public route, cursor or persistent login is added. Provider source advances to 0.3.6 Build 0. Existing Fetcher login/resolve/logout consumers remain supported; minimum compatible stays 1.0.0. Production deployment and cross-repository canonical mirror synchronization remain separate gates.

## 1.0.2 — 2026-10-01

Consumer update required for obsolete Group projections/routes, compatibility role mode, initial delivery alias and re-send route. CY Web adopts direct fields and canonical Email verification routes before provider production deployment. CYACC direct 1.0.1 integration is unaffected; minimum remains 1.0.0. No migration deletes historical authority or Group data.

## 1.0.1 — 2026-09-30

Backward-compatible governance addition:

- define `CONSUMER_SYNC_MANIFEST.json` as the canonical cross-repository contract package membership;
- require cross-repository consumers to keep an exact synchronized mirror and validate it in governance/CI and before deployment;
- keep same-repository consumers on direct canonical reads rather than redundant copies;
- separate contract semantic versioning from document-byte synchronization so documentation-only corrections can sync without artificial contract-version bumps.

## 1.0.0 — 2026-09-30

Initial governed shared-consumer baseline, derived from CYID 0.3.x:

- Workspace Role is directly projected as `SUPER_ADMIN / ADMIN / USER`;
- Identity Admin is an ADMIN capability, not a fourth role;
- Application Access is separate from Role;
- normal consumers use permanent-password login, provider-owned app-scoped Session, resolve and logout;
- raw provider Session tokens remain server/HttpOnly-cookie transport data and are not consumer business data;
- new-Employee first Email verification / first-login password is restricted to the CY Web core account application;
- permanent password boundary is 8–16 Unicode characters;
- consumers keep domain/module/business authorization local unless explicitly promoted into CYID;
- consumer-specific migration notes belong in app handoffs and do not redefine the shared contract.
