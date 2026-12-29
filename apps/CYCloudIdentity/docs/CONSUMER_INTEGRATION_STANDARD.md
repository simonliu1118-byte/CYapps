# CYCloud Identity Consumer Integration Standard

> **Contract version:** `1.8.0`
>
> **Minimum compatible consumer version:** `1.0.0`
>
> **Status:** canonical technical integration standard for every application that consumes CYCloud Identity.
>
> Permanent obligations that make this standard mandatory live in `../PROJECT_RULES.md` and repository/project governance. This document defines the shared technical contract; it is not a fourth rules layer.

## 1. Purpose and authority

CYCloud Identity (CYID) is the shared Identity authority for CY applications.

Every CYID consumer must implement Identity against this standard rather than copying a consumer-specific handoff or inventing an app-local Identity model.

This standard answers the common integration questions:

- how a consumer authenticates a permanent credential;
- how it transports and resolves a CYID Session;
- how Workspace Role / Identity Admin / Application Access are interpreted;
- how password recovery is delegated;
- what first-login behavior a non-core consumer must reject;
- what authorization remains app-local;
- how contract compatibility and upgrades are governed.

Consumer-specific handoffs may document migration from an existing implementation, app-specific browser constraints, or app-local acceptance. They may not redefine this standard.

## 2. Consumer contract versioning

CYID tracks two machine-readable versions:

- `CONSUMER_CONTRACT_VERSION`: newest published consumer contract revision;
- `CONSUMER_MIN_COMPATIBLE_VERSION`: oldest consumer revision still supported by the current provider runtime.

A consumer that has completed CYID integration records the contract it implements in its own `CYID_CONSUMER_VERSION`.

A deployable consumer version is supported only when:

~~~text
CYID minimum compatible version
  <= consumer CYID_CONSUMER_VERSION
  <= CYID current consumer contract version
~~~

The consumer-contract version is independent from CYID product `VERSION`. Internal provider patches that do not alter consumer obligations do not need to advance the consumer contract.

### Compatibility classes

Every CYID PR must declare one of:

- `NONE` — no consumer-visible contract change;
- `BACKWARD_COMPATIBLE` — consumer-visible addition/clarification while existing supported consumers remain valid;
- `CONSUMER_UPDATE_REQUIRED` — consumers must migrate before an old behavior can be retired or before the compatibility minimum advances.

For `BACKWARD_COMPATIBLE` and `CONSUMER_UPDATE_REQUIRED`, update this standard, `CONSUMER_CONTRACT_VERSION`, and `CONSUMER_CONTRACT_CHANGELOG.md` in the same work item.

A breaking provider deployment must not strand an existing production consumer outside the supported version window. Keep a compatibility path during migration, or coordinate the affected consumer updates before raising `CONSUMER_MIN_COMPATIBLE_VERSION`.

### Cross-repository contract synchronization

CYID publishes `CONSUMER_SYNC_MANIFEST.json` as the machine-readable list of shared contract artifacts that must be mirrored by consumers living in another repository.

Cross-repository consumers must:

- keep a synchronized mirror of every manifest-listed file under their governed contract-mirror directory;
- provide a repeatable sync command/script that refreshes those files from CYID `main`;
- validate mirror bytes against CYID `main` in governance/CI and before development/production deployment;
- treat the mirror as a read-only synchronized copy, never as a new authority;
- update the mirror whenever any manifest-listed source file changes, even when `CONSUMER_CONTRACT_VERSION` does not change.

Consumers in the same repository as CYID must read the canonical files directly and must not create a redundant mirror.

## 3. Identity authority boundary

CYID owns:

- Workspace identity;
- Employee identity and Employee No;
- permanent credentials;
- Workspace Role;
- Identity Admin capability;
- Application registry and Employee Application Access;
- normal Identity Session creation, resolve, expiry and revocation;
- Email verification;
- password recovery and Identity OTP flows;
- protected Super Admin authority.

A consumer must not create a competing copy of:

- password/verifier authority;
- CYID OTP/recovery authority;
- CYID Workspace Role semantics;
- CYID App Access authority;
- CYID Session authority.

Consumers may keep a local Employee/member projection keyed by stable CYID `employeeId` for business ownership, audit and local authorization.

## 4. Role and capability projection

Every consumer directly adopts:

~~~text
CYID SUPER_ADMIN -> consumer SUPER_ADMIN
CYID ADMIN       -> consumer ADMIN
CYID USER        -> consumer USER
~~~

`Identity Admin` is an extra capability on `ADMIN`; it is never a fourth role.

Consumers must not:

- derive coarse authority from legacy `groupKeys`;
- recreate `USER_ADMIN` or another compatibility role;
- infer a different global role from local business permissions.

Required consistency:

~~~text
isWorkspaceSuperAdmin === (workspaceRole === "SUPER_ADMIN")
isIdentityAdmin === true only when workspaceRole === "ADMIN"
~~~

## 5. Application Access

Workspace Role and Application Access are independent.

For a non-core consumer application:

- Super Admin may enter automatically when the Application is enabled for the Workspace;
- every other Employee requires current direct Application Access;
- new Employee App Access defaults ungranted unless an approved flow explicitly grants it;
- Role changes do not silently add/remove App Access.

A consumer must not treat local UI visibility as App Access authority.

## 6. Runtime configuration and service topology

Preferred Cloudflare topology:

~~~text
Browser
  -> consumer Worker
  -> private IDENTITY Service Binding
  -> CYCloud Identity Worker
  -> Identity D1
~~~

A consumer Worker receives deployment-injected values equivalent to:

~~~text
IDENTITY
IDENTITY_APPLICATION_ID
IDENTITY_WORKSPACE_ID
~~~

Binding names may differ only when the app has a documented reason, but semantics must remain equivalent.

Production Workspace IDs, registered Application IDs, actual provider service names and secrets are deployment data and must not be hard-coded into Public source.

## 7. Permanent-password login

Normal consumer login calls:

`POST /v1/identity/login`

Request semantics:

~~~json
{
  "workspaceId": "<runtime workspace id>",
  "applicationId": "<runtime application id>",
  "employeeNo": "0001",
  "password": "<permanent password>"
}
~~~

Permanent password input uses the shared boundary: **8–16 Unicode characters**.

A normal success contains a normalized principal and app-scoped provider Session.

Consumers must validate the provider response before creating browser login state.

## 8. First-login / Email-verification boundary

The new-Employee first Email-verification flow belongs to the **CY Web core account application + CYID**.

A non-core consumer must not:

- accept the one-time first-login password as a normal login;
- receive or persist a first-login ticket;
- create a normal Session from `passwordChangeRequired`;
- implement a parallel 「啟用帳號」flow;
- create the first permanent password for a never-verified Employee.

If `POST /v1/identity/login` returns a first-login-required response to a non-core consumer, fail closed and direct the user to CY Web.

A first-login ticket is not a Session and must never authorize a consumer business API.

## 9. Normalized principal

Consumers normalize at least:

~~~ts
type WorkspaceRole = "SUPER_ADMIN" | "ADMIN" | "USER";

interface IdentityPrincipal {
  workspaceId: string;
  employeeId: string;
  employeeNo: string;
  displayName: string;
  workspaceRole: WorkspaceRole;
  isIdentityAdmin: boolean;
  emailVerified: boolean;
  isWorkspaceSuperAdmin: boolean;
  credentialVersion: number;
  employeeRevision: number;
}
~~~

A consumer may retain extra descriptive provider fields but must not use legacy compatibility fields as forward authority.

## 10. Session transport

CYID owns Session authority.

Consumer requirements:

- do not mint a second independent Identity Session as the forward authority;
- do not persist raw provider Session tokens in consumer business tables;
- do not expose raw provider Session tokens to localStorage/sessionStorage, URL/query/hash, application log, Audit payload or analytics;
- browser transport uses an app-specific HttpOnly + Secure cookie or an equivalently protected transport;
- cookie `SameSite` policy is chosen and tested per consumer/browser constraints; it must not enable cross-site token leakage;
- cookie lifetime is bounded by provider `expiresAt`;
- clearing a browser cookie is not a substitute for provider logout.

Existing app-specific browser compatibility may justify `SameSite=Lax` instead of `Strict`; such exceptions do not change CYID authority.

## 11. Session resolve

Every protected consumer server request that depends on Identity authority must resolve/revalidate the provider Session or use an approved short-lived server cache that cannot outlive provider invalidation requirements.

Canonical provider endpoint:

`POST /v1/identity/session/resolve`

Headers include:

~~~text
Authorization: Bearer <opaque provider session token>
x-identity-application: <runtime application id>
~~~

The consumer must accept current provider authority for:

- session expiry/revocation;
- Employee enabled state;
- Workspace state;
- credential version;
- current Workspace Role;
- Identity Admin capability;
- Application enabled state;
- direct Employee Application Access.

A stale browser page never preserves server authority after provider rejection.

### 11.1 Optional private cache-invalidation capability (1.0.3)

A trusted consumer gateway may bind the named `ConsumerAuthoritySync` Worker entrypoint using a private RPC Service Binding (consumer name `IDENTITY_AUTHORITY`). It supplements the existing `IDENTITY` Fetcher; it has no public HTTP endpoint. This optional capability is **BACKWARD_COMPATIBLE**, minimum compatible remains 1.0.0; existing login/resolve/logout consumers and bindings keep working.

`invalidateCache({workspaceId, applicationId, authorities})` accepts at most 10,000 already-confirmed cache descriptions: `employeeId`, positive `credentialVersion` / `employeeRevision`, canonical `workspaceRole`, boolean `isIdentityAdmin` / `emailVerified`. The gateway derives Workspace/Application from deployment configuration and authenticates its own consumer Device; it must not expose arbitrary scope selection or a public provider proxy.

The provider returns `{workspaceId, applicationId, available, invalidated}`. `available` reports Workspace/Application enablement; `invalidated` contains supplied IDs whose current Employee/enabled/Role/App Access/credential/revision/capability/Email state no longer matches (including deleted or foreign-scope IDs). It compares current indexed authority, so no cursor or missed event can preserve obsolete entries. No principal, Session, verifier, password, permission grant or authority mutation is returned. An unchanged entry is not authorization for a protected operation; normal Login → Resolve → Logout and app-local permission enforcement remain required.

Temporary service failure retains only the consumer's separately approved offline semantics. Known denial invalidates subordinate authority; the capability cannot restore a cache entry or change an old password proof into a newly privileged principal. Polling cadence and offline exceptions are consumer-specific. Empty checks establish service/scope availability without creating Employee authority. Provider work is read-only: one scope lookup and one indexed cached-ID query, no Session/heartbeat writes. Measure real Worker/D1 usage before rollout; actual quotas are deployment data.

## 12. Immediate invalidation behavior

At minimum, subsequent protected requests must stop authorizing after:

- Employee disable;
- relevant Role change/session invalidation;
- permanent credential change/reset;
- Application Access removal;
- forced Email recovery;
- protected Super Admin transfer.

Consumers must fail closed if current Identity authority cannot be established.

## 13. Logout

Normal logout calls:

`POST /v1/identity/logout`

with the current provider bearer token and consumer Application header.

Provider revocation is the authority action. Browser cookie deletion is local cleanup.

## 14. Password recovery

Consumers that expose password recovery delegate it to CYID:

- `POST /v1/identity/password-recovery/start`
- `POST /v1/identity/password-recovery/confirm`

The consumer supplies runtime Workspace ID server-side and follows the shared 8–16 Unicode permanent-password boundary.

Recovery-start UX must remain non-enumerating unless CYID explicitly changes that contract. Do not recreate account enumeration merely to preserve a legacy masked-Email UI.

## 15. Error normalization

Consumers expose stable app-local error classes instead of raw provider/storage internals.

Recommended shared classes:

| Condition | Stable consumer class |
| --- | --- |
| no authenticated Session | `AUTH_REQUIRED` |
| invalid/revoked Session | `AUTH_INVALID` |
| malformed login | `INVALID_LOGIN_REQUEST` |
| credential rejected | `LOGIN_FAILED` |
| Application Access denied | `ACCESS_DENIED` |
| rate limited | `LOGIN_RATE_LIMITED` |
| provider unavailable/invalid response | `IDENTITY_UNAVAILABLE` |

Consumers may add app-specific errors outside the Identity boundary.

## 16. App-local authorization

CYID answers:

~~~text
Who is the Employee?
What is the Workspace Role / Identity capability?
May this Employee enter this Application?
~~~

The consumer answers:

~~~text
Which app modules/features may this Employee use?
Which domain records/actions are allowed?
~~~

Business/module authorization remains app-local unless the CYID permanent rules explicitly promote a capability into the shared Identity model.

Local authorization must be enforced server-side on protected APIs; UI/navigation visibility is not authority.

## 17. Identity-management UI boundary

CY Web is the primary shared account-management UI.

A normal consumer does not need to duplicate:

- Employee creation;
- first Email verification;
- resend verification Email;
- Identity Admin grant/revoke;
- App Access management;
- forced activated-account Email recovery;
- Super Admin transfer;
- Workspace security policy.

If a consumer exposes a subset of these operations later, it remains CYID-backed and must use the same authority contract.

### 17.1 Optional application registration through the core account portal

Contract 1.0.4 adds `POST /v1/admin/identity/applications`. It accepts only
`{applicationId, displayName}`: the ID normalizes to uppercase and must contain
2–64 ASCII letters, digits, underscores or hyphens; the trimmed name contains
1–120 Unicode characters and no control characters. Only the current Workspace
Super Admin's valid Session for the configured core account application may call
it. Workspace scope comes exclusively from that Session, never from request
body or consumer business Workspace IDs.

The operation registers the global catalog entry if absent and enables that
application for the actor's existing Workspace. An existing catalog ID is reused
only with the exact same display name and active status; this route never renames
or globally reactivates an existing application, changes another Workspace,
changes the core application, or creates Employee App Access. Re-enabling an
existing Workspace entry preserves its existing grants; eligible previous grants
may therefore allow entry again. Existing revoked Sessions remain revoked.

Registration, Workspace enablement and audit are one D1 transaction, with current
core Session/credential/Workspace Super Admin authority checked again inside it.
Repeating the same valid request does not duplicate catalog or Workspace entries;
each accepted call is audited. Success returns
`{workspaceId, application: {applicationId, displayName, enabled: true}}` in the
normal provider envelope. Stable errors are `CORE_SUPER_ADMIN_REQUIRED` (403),
`INVALID_APPLICATION_REGISTRATION` (400), `CORE_APPLICATION_ACCESS_LOCKED` (409)
and `APPLICATION_REGISTRATION_CONFLICT` (409).

Contract 1.1.0 adds the optional body field `ssoReturnUrl` (string = set, `null` =
clear, absent = unchanged), the response field `application.ssoReturnUrl` and the
admin snapshot column `applications[].sso_return_url`. Validation, canonical form
and the extra error codes `INVALID_SSO_RETURN_URL` (400) and
`SSO_RETURN_URL_SHARED_APPLICATION` (409) are defined in §21.1. Consumers that do
not send the field keep the 1.0.4 behavior.

Contract 1.3.0 adds the optional body field `displayNameZh` (string = set, trimmed,
1-60 characters, no control characters; `null` = clear; absent = unchanged), the
response field `application.displayNameZh` and the admin snapshot column
`applications[].display_name_zh`. It is a display-only Chinese name: the English
`displayName` stays the system name, and IDs, matching and access never use it.
Extra error codes: `INVALID_APPLICATION_ZH_NAME` (400) and
`APPLICATION_SHARED_ACROSS_WORKSPACES` (409, the application is registered by
another Workspace). A real change is audited as `application_zh_name_updated`.

CY Web exposes this as an explicit Super Admin registration action and refreshes
the existing application-access snapshot. Ordinary consumers continue to use the
existing login/resolve/logout and App Access contracts. Registering an application
does not configure service bindings, enable a consumer's CYID flag, merge identity
and business Workspaces, or authorize a production rollout.

### 17.2 Temporary testing account deletion — 2026-10-15

Contract 1.0.5 adds optional `testingAccountDeletionAllowed: boolean` to the admin
snapshot. An absent/false field retains the pending-only delete UI. During the
explicitly approved testing period the existing `DELETE
/v1/admin/identity/employees/{employeeId}` also accepts previously verified
accounts, but only for the current Super Admin's core account application Session.
Self-deletion, the protected Super Admin and foreign-Workspace targets remain
forbidden. Normal ADMIN/Identity Admin retain only their existing pending-account
management permissions. The server rechecks target revision and live core Super
Admin Session/authority transactionally before deleting a verified account.

Deletion removes the Employee and its provider-owned credentials, first-login
material, Sessions and direct App Access by existing FK cascades; scoped Email
verification/password-reset challenges are removed in the same transaction.
Consumer-owned business history/member projections are retained and must never
be rebound by employee number or email. Recreating the same number/email receives
a fresh employeeId, no inherited Session or App/Module Access.

Account creation (including its initial Email delivery result) and account
deletion append Identity audit events again since contract 1.7.0; they were
suppressed from 2026-10-15 to 2026-12-28. The remaining source-owned
`ACCOUNT_LIFECYCLE_TESTING` default, verified deletion=true, must be restored to
false before the first business release. Root project TODO tracks restoration and
actual acceptance; this is not a permanent rules change.

### 17.3 Account log — 1.7.0

`GET /v1/admin/identity/account-log` lets the current Super Admin, through the core
account application Session only, read who changed which account and when. It is
optional and read-only; every other caller receives `403 CORE_SUPER_ADMIN_REQUIRED`.

- Query (all optional): `scope` (`account` default, or `all` to add password,
  verification, security-policy and application-registration events), `actions`
  (comma list of `created`, `updated`, `status`, `deleted`, `application_access`,
  `identity_admin`, `super_admin`; overrides `scope`), `from` (inclusive) and `to`
  (exclusive) ISO instants, `q` (employee number or name of either person, at most
  100 characters), `limit` (1-100, default 50), `cursor`. Anything else is
  `400 INVALID_ACCOUNT_LOG_QUERY`.
- Result: `{events, nextCursor}`, newest first. Each event has `eventId`,
  `eventType`, `occurredAt`, `actor` and `target` (`{employeeNo, displayName}` as
  they were at that moment, or `null`), `application`
  (`{displayName, displayNameZh}` or `null`) and `detail`.
- `detail` only ever holds `changes` (`employeeNo`, `displayName`, `roleKey`,
  `enabled`, each `[before, after]`), `emailChanged`, `enabled`, `previousEnabled`
  and `roleKey`. Events older than 1.7.0 may lack before-values. No password,
  Email address, code, token or internal employee ID is returned.
- Single sign-on handoffs are never listed. Consumers must show an unknown
  `eventType` generically instead of failing.

## 18. Consumer adoption and update procedure

When an application begins CYID integration:

1. read the current `CONSUMER_INTEGRATION_STANDARD.md`;
2. read the current consumer contract/version window;
3. add `CYID_CONSUMER_VERSION` to the consumer project/repository;
4. if the consumer is in another repository, synchronize the full `CONSUMER_SYNC_MANIFEST.json` package and enable exact mirror validation;
5. implement against canonical CYID endpoints/fields;
6. keep domain authorization local;
7. add automated source/session/error acceptance;
8. deploy to development first;
9. run app-specific browser/device acceptance;
10. record any app-specific permanent exception only in that app's `PROJECT_RULES.md`;
11. never copy shared CYID semantics into a handoff as an independent authority.

When CYID updates the consumer contract:

- every affected consumer workstream must review the standard/changelog;
- backward-compatible changes may be adopted while the consumer remains inside the supported version window;
- consumer-update-required changes must be implemented before the provider removes the old compatible behavior;
- consumer deployment must refuse a declared `CYID_CONSUMER_VERSION` older than `CONSUMER_MIN_COMPATIBLE_VERSION`.

## 19. Minimum shared acceptance

Every normal consumer should prove at least:

- permanent-password login;
- App Access allowed/denied behavior;
- direct Role projection;
- Identity Admin remains a capability, not a role;
- Session resolve;
- immediate invalidation on Employee/App Access/credential authority changes;
- provider logout;
- first-login password rejected as normal consumer auth;
- first-login ticket rejected as Session;
- raw provider token absent from client storage/logs/source;
- local business authorization remains server-side and app-local.

Real-device/browser checks remain consumer-specific.

## 20. Canonical relationship

Permanent obligation source:

- `../PROJECT_RULES.md`

Shared technical consumer contract:

- this document;
- `AUTH_CONTRACT.md`;
- `ROLE_AND_ACCESS_MODEL.md`;
- `ARCHITECTURE.md`;
- `../CONSUMER_SYNC_MANIFEST.json` for cross-repository mirror membership.

Consumer-specific handoffs contain only migration/app differences and may never override the documents above.

## Consumer Contract 1.0.2 retirement

- Direct principal fields remain the shared authority. Optional legacy `groupKeys` / `applicationRoleKey`, Group CRUD/membership/App Access routes, compatibility-role-mode and Group snapshot arrays are retired. Historical applied D1 migrations/data remain; they are not runtime authority.
- Initial Email verification re-send uses `/v1/admin/identity/employees/{employeeId}/email-verification/resend-initial`; activated-account re-verification retains `/email-verification/resend`. Initial delivery results use `emailVerificationDelivery`; the old `activationDelivery` alias and `/activation/resend` route are retired.
- Consumer Impact: **CONSUMER_UPDATE_REQUIRED** for consumers of these obsolete fields/routes. CY Web adopts 1.0.2 and must deploy before provider retirement reaches production. CYACC direct-principal/session integration does not use these fields/routes and remains compatible with its declared 1.0.1. Minimum compatible remains 1.0.0; it is not raised across unaffected consumers.
- Daily production deployment requires the deployed core consumer to report adopted contract 1.0.2 and does not import development authority.

## 20. Private operational notification capability

Contract 1.0.6 optionally exports the named private RPC entrypoint `ConsumerNotifications`. A trusted server consumer may bind it to the same canonical Identity provider as its `IDENTITY` Fetcher, with an app-local binding name such as `BACKUP_NOTIFICATIONS`. There is no public HTTP route. Existing consumers and minimum 1.0.0 remain supported.

`notifySuperAdmin({workspaceId, applicationId, type: "backup_health_failed", eventId})` accepts only a deployment-derived scope and an opaque UUID incident ID. The consumer owns backup checks, incident state and local business authorization; it must not expose a browser-callable relay or allow browser-selected scope. No recipient, subject, message, finance data, backup contents, resource identifiers or Session is accepted.

The provider revalidates active Workspace, registered/enabled Application and the current protected Super Admin pointer with an enabled Employee and verified Email. It sends fixed generic text using the canonical Email adapter and shared global/Workspace budget. No Email address is returned or copied into app storage. A bounded delivery slot per Workspace/Application/type coalesces concurrent requests; successful incident IDs are idempotent while current, and new incidents are rate-limited to one delivery per hour. Return status is `delivered`, `already_delivered` or `deferred`; failures expose stable codes only. Consumer retries deferred/failed delivery with the same active incident ID, and keeps its login warning until its checks recover. An ambiguous transport failure can cause a repeated alert; it cannot authorize any account or business action.

This binding is a trusted machine capability, not an Identity Session or App Access grant. Deployments must restrict who can attach private bindings. Consumer credential storage, direct provider database access and a second mail credential in each app are unnecessary.

## 21. 單一登入入口（SSO portal handoff，1.1.0；預覽 1.2.0；中文名稱與 App 清單 1.3.0；入口 Email 1.4.0）

Contract 1.1.0 新增選用的單一登入：只有 CY Web（core account portal）有登入頁；其他 App 需要登入時導向 CY Web，CY Web 確認後向 CYID 取得一次性交換碼並轉回該 App 已登記的回跳網址，該 App 再以自己的 `IDENTITY` binding 向 CYID 兌換成**自己的新 Session**。設計與驗收清單見 `SSO_PORTAL_DESIGN.md`；provider 接口細節見 `AUTH_CONTRACT.md` §13。

**相容性：BACKWARD_COMPATIBLE。** 未採用的 consumer 照舊使用 login／resolve／logout；最低相容版本維持 1.0.0。各 App Session 仍互相獨立；不得改用跨子網域共用 cookie；CYID 不提供公開網頁或公開 API。

**登入規則：** 網頁 App 一律使用 CY Web 單一入口登入（不再自建登入頁）；桌面程式（例如 CYInvoice）不使用入口，維持只在權限操作時驗證。

### 21.1 回跳網址登記（Super Admin，經 §17.1）

- 一個 App 只有一個回跳網址：`https://` 加該 App 自訂網域上的固定路徑，例如 `https://price.example.com/auth/sso/callback`。
- 只接受網域名稱（不接受 IP、`localhost`、結尾點）；不得含帳密、port、query、fragment、`%` 編碼、`\`、`//` 或 `.`／`..` 路徑段。主機名轉小寫後儲存為 `https://<host><path>`；路徑大小寫保留。
- 任何比對都是**完整字串相等**，不用前綴、萬用字元或再正規化。
- 已被其他 Workspace 登記的 App 不能由單一 Workspace 變更回跳網址（`409 SSO_RETURN_URL_SHARED_APPLICATION`）。
- 變更寫 Audit。未登記回跳網址的 App 不能使用單一登入。

### 21.2 入口（CY Web）義務

- 路由 `/sso?app=<APPLICATION_ID>&state=<state>`：`state` 只接受 32–128 字元 base64url，原樣帶回、不保存；不接受任何回跳網址參數。
- 未登入：顯示同一份 CY Web 登入頁，登入成功後回到 `/sso` 繼續；首次登入、忘記密碼、變更 Email 都在 CY Web 完成後才繼續。剛在本流程輸入密碼登入者直接繼續，不再顯示確認畫面。
- 已登入：**每次**先顯示確認畫面「以 <姓名>（<員工編號>）前往 <App 名稱>？」；按「前往」以 POST＋CSRF 保護送出後才呼叫 `POST /v1/identity/sso/handoff/issue`（帶入口自己的 Session 與 `x-identity-application`），body 只放 `applicationId`。按「取消」回首頁，不發碼。
- 確認畫面顯示 App 名稱與可否進入，改由 `POST /v1/identity/sso/handoff/preview`（1.2.0，只限入口、唯讀）取得：body 只放 `applicationId`；回 `{application:{applicationId,displayName,displayNameZh,origin}, access}`（1.3.0 起多 `displayNameZh`，字串或 `null`；入口優先顯示中文名稱、沒有時顯示 `displayName`；`origin` 只有回跳網址的 `https://網域`，供入口挑選 App 圖示），`access` 為 `allowed`／`denied`／`first_login_required`。`denied` 與 `first_login_required` 時直接顯示對應訊息、不顯示「前往」、不發 CSRF token；`404 SSO_APPLICATION_UNAVAILABLE` 顯示尚未設定單一登入。預覽不發碼、不寫資料、不回 `returnUrl`，不能取代發碼時的檢查（`issue` 仍是最終把關）。Provider 為 1.1.0 時預覽路由不存在，入口須退回顯示 App ID、access 未知，仍由 `issue` 把關。

### 21.3 App 清單（1.3.0）

入口側欄的網頁 App 入口改由 `POST /v1/identity/sso/applications`（只限入口、唯讀）取得，不再寫死於入口程式：帶入口自己的 Session 與 `x-identity-application`，body 必須是 `{}`（任何其他欄位 → `400 INVALID_SSO_HANDOFF_REQUEST`）。回 `{applications:[{applicationId,displayName,displayNameZh,origin}]}`，只含 active、Workspace 已啟用、已登記回跳網址、非 core app，且目前員工有 Application Access（Super Admin 同 issue 規則）的 App；員工尚未完成首次登入時回空清單。`origin` 只有回跳網址的 `https://網域`，不回 `returnUrl`。不寫資料、不寫 Audit。呼叫者與 Session 錯誤同預覽（`403 SSO_PORTAL_REQUIRED`、`401 SESSION_INVALID`）。Provider 低於 1.3.0 時路由不存在（404），入口須視為空清單。
- 成功後以 `303` 轉到 CYID 回傳的 `returnUrl`，只附加 `?code=<code>&state=<state>`（各自 URL encode）。不得自行組合或替換回跳網址。
- 錯誤對應：`FIRST_LOGIN_REQUIRED` → 引導完成首次登入；`APPLICATION_ACCESS_DENIED` → 顯示「此帳號沒有 <App 名稱> 的使用權限」，不轉址；`SSO_APPLICATION_UNAVAILABLE` → 顯示該 App 尚未設定單一登入，不轉址。
- `/sso` 與確認畫面回應加 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`。交換碼與 Session token 不得寫入 log、Audit、analytics 或瀏覽器儲存。

### 21.3 目標 App 義務

- 未登入的頁面請求：產生 state（32 bytes 隨機值 base64url），存 cookie `__Host-<app>_sso_state`（`HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`，不設 `Domain`），`303` 到入口 `/sso?app=<自己的 application id>&state=<state>`。API 請求仍回 `401`，由前端導向。
- 回跳路由（建議 `/auth/sso/callback`，須與登記值完全相同）：
  1. 以常數時間比對 query `state` 與 state cookie；缺少、不符或 cookie 已過期 → 顯示錯誤頁，**不兌換**。
  2. 不論成功與否立即刪除 state cookie。
  3. 以自己的 `IDENTITY` binding 呼叫 `POST /v1/identity/sso/handoff/redeem`，header `x-identity-application` 為自己的 application id，body 只放 `{ "code": "<code>" }`。
  4. 成功時依 §7／§10 驗證回應並設定自己的 Session cookie（`HttpOnly; Secure; SameSite=Lax`、不設 `Domain`、到期不超過 provider `expiresAt`），`303` 到 `/`，網址不留 code。
  5. `401 SSO_HANDOFF_INVALID` → 顯示「登入連結已失效，請重新登入」並可重新導向入口；`429 AUTH_RATE_LIMITED` → 稍後再試；不得重送同一交換碼。
- 回跳路由回應加 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`；不得把 code、state 或 Session token 寫入 log、Audit、analytics、錯誤訊息或瀏覽器儲存。
- 兌換得到的是一般 Session：之後照 §11 resolve、§13 logout（只登出本 App）。first-login ticket 永遠不會由兌換取得。
- 舊登入頁在試行期間保留為備援，不再是預設入口；之後依 `SSO_PORTAL_DESIGN.md` 第 5 階段移除。

### 21.4 Provider 保證

- 交換碼 32 bytes 隨機（43 字元 base64url），只存 SHA-256、60 秒、單次使用、綁定目標 App；第一次被出示即作廢。
- 兌換時重新檢查員工、Workspace、App、Application Access、憑證版本與發碼用的入口 Session；發碼後被停用、撤銷權限、改密碼或登出入口的人換不到 Session。
- 兌換失敗一律 `SSO_HANDOFF_INVALID`；失敗次數依 App 限制。
- Audit 記錄發碼與兌換的成功／失敗（App、員工、結果、原因代碼），不記交換碼或 token。

## 22. 共用帳號選單（1.5.0）

右上角帳號選單（頭像＋姓名＋角色＋選單）是所有 CYID consumer 共用的單一元件 `<cy-account-menu>`，由 CYID 在 runtime 提供（`/ui/account-menu/v1.js`），視覺與行為以 CY Web 為標準。完整 API 見 CYID 的 `docs/SHARED_ACCOUNT_MENU.md`。

**相容性：BACKWARD_COMPATIBLE。** 元件是選用接口，未採用的 consumer 不受影響；最低相容版本維持 1.0.0。

- 網頁 App 的右上角帳號選單**必須使用此元件**，不得複製其程式碼或另做一份；元件載入失敗時才退回自己的陽春「姓名＋登出」。
- 載入方式：consumer Worker 以 `IDENTITY` service binding 把 CYID 的 `/ui/account-menu/v1.js` 同源轉送為 `/_cyid/ui/account-menu/v1.js`（只轉送、不存副本、不附憑證），頁面以 `<script type="module" src="/_cyid/ui/account-menu/v1.js">` 載入；瀏覽器不直接連 CYID、CYID workers.dev 位址不得出現在頁面，CSP 維持 `script-src 'self'`。路徑為大版本，同一路徑只做向下相容的新增。
- 元件只負責畫面：不讀 cookie／token／storage、不發網路請求。選單項目（`items`）與登出動作屬於各 App；登出仍依 §13，授權仍由各 App server 決定。
- 事件：`cy-account-select`（`detail.id`）、`cy-account-logout`。顏色、字級、圓角鎖定在元件內，各網站不得變更（超級管理員金、管理員銅、一般使用者灰，所有網站相同）；只有 `theme` 屬性切換淺色／深色。

## 23. 共用左邊目錄（1.6.0）

左邊目錄（品牌區＋分組項目；手機為滑出選單）是所有 CYID consumer 共用的單一元件 `<cy-side-nav>`，手機上方列的 ≡ 按鈕是同一支程式的 `<cy-nav-toggle>`，由 CYID 在 runtime 提供（`/ui/side-nav/v1.js`）。完整 API 見 CYID 的 `docs/SHARED_SIDE_NAV.md`。

**相容性：BACKWARD_COMPATIBLE。** 選用接口，未採用的 consumer 不受影響；最低相容版本維持 1.0.0。

- 有左邊目錄的網頁 App **必須使用此元件**，不得複製程式碼或另做一份。載入方式與 §22 相同：同源轉送為 `/_cyid/ui/side-nav/v1.js`，不存副本、不附憑證，CSP 維持 `script-src 'self'`。
- **品牌區：** 只有 CY Web 使用 `brand="suite"`（上「志遠企業管理系統」、下「CY Web」）；其他 App 一律上方灰色小字「志遠 ChihYuan」（元件內建）、下方 App 主標題（`app-name`）。
- 目錄項目（`groups`）、路由與誰看得到哪一項屬於各 App；元件顯示不是授權來源。
- 尺寸、間距、字級、顏色鎖定在元件內；App 只能選主色（`accent`：`blue`／`rose`／`petrol`）與 `theme`。
- 元件子元素必須放一組可用的純連結，元件載入失敗時仍能換頁。
- **自行排序（1.8.0，選用）：** 分組設 `sortable: true` 時，標題右邊多一顆小按鈕，按下才進入排序；✓ 發出 `cy-nav-reorder`（`detail.group`、`detail.keys`）。只有 CY Web 的「業務模組」使用，其他網站不提供。順序由 App 自己儲存，元件不存也不發請求；順序只影響顯示，不是授權來源。沒設 `sortable` 時外觀與行為不變。

## 24. 共用深淺色切換（1.6.0）

「系統／淺色／深色」切換是所有 CYID consumer 共用的單一元件 `<cy-theme-switch>`（`/ui/theme-switch/v1.js`）。完整 API 見 CYID 的 `docs/SHARED_THEME_SWITCH.md`。

**相容性：BACKWARD_COMPATIBLE。** 選用接口；最低相容版本維持 1.0.0。

- 提供深淺色切換的網頁 App **必須使用此元件**，不得另做一份。同源轉送為 `/_cyid/ui/theme-switch/v1.js`，規則同 §22。
- **預設位置**是帳號選單的 `appearance` slot（電腦版在帳號按鈕左邊、手機版在選單內）；App 有需要可放別處，外觀不變。
- 選擇記在各 App 自己的偏好 cookie（名稱以 `-ui-theme` 結尾），不含身分資料；元件不讀其他 cookie。
- 深色的頁面顏色與首次繪製前套用屬各 App。
