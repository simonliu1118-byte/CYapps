# CYInvoice 雲端版長期藍圖與上線路線

更新日期：2026-11-05。本文件只保留長期產品藍圖；目前工程V3.1.46、已部署Cloud0.9.14／schema23，正式Release仍V3.1.0。實際部署完成證據見MCP交接，不把舊Phase A～E當現行實作順序。

版本與工作來源：**[V3.2 現行完整交付計畫](V3_2_IMPLEMENTATION_PLAN.md)** 唯一說明 A～H、合併後的四個交付批次與安全驗收；[TODO](TODO.md) 唯一保留跨版本待辦與工程狀態；[V3.0／V3.1 發行後真人驗收](POST_RELEASE_ACCEPTANCE.md) 仍獨立追蹤。永久規則以 `AGENTS.md` 指向的根與專案規則為準。

目前定案的核心策略是：**V3.0 先解決志遠高雄單一公司的多機協同，不提前把尚未發生的多公司／SaaS需求做進產品；但底層不得把未來擴充路堵死。**

Workspace／Device／Device Token／SUPER_ADMIN／Email Recovery 的完整定案生命週期見 `CLOUD_IDENTITY_LIFECYCLE.md`；本文件保留長期架構與實作順序。

## 1. 長期產品藍圖

### 1.1 CYInvoice V3.0：志遠高雄單公司、多機協同

V3.0 的實際目標只有一個：

> 讓志遠高雄目前同一家公司／同一統編下的多台 CYInvoice 電腦，可以共用中央員工、裝置、待辦、同步與稽核資料，並在 Cloud 暫時失效時仍可安全使用最後成功同步的中央 Employee 快取與既有本機業務能力。

V3.0 不做：

- 多公司新增／刪除／切換 UI。
- `company_id` 全面導入。
- 跨公司員工權限。
- 跨公司待辦、查詢、報表或營運統計。
- 每家公司不同 AMEGO 設定的中央管理。

V3.0 可以在 Workspace 上保存目前公司的顯示名稱／統編等必要 metadata，但 **Workspace ID 不得直接等於統編**。

### 1.2 V4.0：志遠台北／台中等多公司

2026-10-23使用者明確將多公司排入V4.0，不在任何V3.x版本實作；待辦只在[TODO V4.0](TODO.md#後續版本候選保留需求)追蹤。V3單公司卡由CYInvoice超管編輯並沿原雲端設定同步，新電腦自動取得；完整設計只在[V3.2計畫§2.5](V3_2_IMPLEMENTATION_PLAN.md)維護，不實作CYWEB限定編輯。

未來志遠若加入台北、台中或其他不同統編公司，仍可共用同一個 Workspace，SUPER_ADMIN 也可維持同一位管理者。

屆時才正式插入 Company／Business Unit 層：

```text
Workspace：志遠
├─ Company：高雄
├─ Company：台北
└─ Company：台中
```

至少先達成「各公司內部多機協同」即可；是否提供跨公司切換、跨公司權限、跨公司待辦或統計，留到當時再依實際需求決定。

V3.x 舊資料因為保證只有單一公司，未來升級時可以自動建立第一個 Company，並把既有 Workspace 內的公司相關資料歸到該 Company，不需要人工逐筆判斷。

### 1.3 更長期：對外販售／開源

CYInvoice Windows Client 不應綁定特定雲端供應商或資料庫。

長期應維持：

```text
CYInvoice Windows Client
        │ HTTPS
        ▼
CYInvoice-compatible Cloud API
        │
        ├─ Cloudflare Worker + D1
        ├─ ASP.NET + PostgreSQL
        ├─ 自架服務
        └─ 其他相容實作
```

對外使用時，使用者是誰、使用哪一家 Cloud、同一 Workspace 內有幾家公司，皆不應成為 Windows Client 的硬編碼假設。CYInvoice 只需提供穩定、技術中立的 Cloud API Contract／Integration Guide。

Cloudflare Worker + D1 是目前專案的 reference implementation，不是 CYInvoice 的必要執行環境。

## 2. 必須固定的架構邊界

### 2.1 Workspace = 協作與管理範圍

Workspace 不是統編、不是 AMEGO 帳號、也不等於任何特定 Cloud tenant 技術名詞。

V3.0 可以暫時採「一個 Workspace 實際只服務一家公司」，但不得把「Workspace 永遠只能有一家公司」寫成不可拆解的永久假設。

Workspace 建立後不因 Device 遺失、Windows 重灌或 Token 遺失而重新建立。

### 2.2 Company = 未來的發票營業人範圍

V3.0 不需要正式 Company entity／`company_id`。

未來多公司版本才加入 Company 層，由 Company 承載：

- 統編。
- 公司顯示名稱。
- 公司自己的業務資料範圍。
- 公司自己的 AMEGO 身分／設定關聯。

因此 V3.0 不應把 `workspace_id` 設計成統編，或讓資料表／API 名稱暗示 Workspace 永遠等於公司。

### 2.3 Device = 電腦身分

每台 CYInvoice 電腦必須有獨立 Device ID／Device Token。

Device 與 Employee 是不同身分；一台電腦可以由不同員工操作，同一員工也可以在不同裝置上執行授權操作。

`device_id` 由 Cloud 建立；Device Token 由 Windows 先以安全亂數產生並 protected storage 保存，Cloud 只保存 Token hash。

未來多公司時，是否讓 Device 綁預設 Company 屬於後續產品功能，不在 V3.0 寫死。

### 2.4 Employee = 人的身分

員工／管理員／SUPER_ADMIN 是人的權限身分，不是電腦身分。

V3.0 的 Workspace **永遠只允許一名 SUPER_ADMIN**；ADMIN 可多人。若要更換 SUPER_ADMIN，只能由現任 SUPER_ADMIN 對指定 ADMIN 執行原子的「移交超管權限」，同一操作中原超管降為 ADMIN、新超管升為 SUPER_ADMIN。

長期應允許一個 Workspace 級 SUPER_ADMIN 管理多家公司；一般員工未來才視需求增加 Company scope。

V3.0 維持目前 per-operation authentication，不改成程式啟動即持續登入。

### 2.5 Employee authority：Local 與 Cloud 不做雙主

單機模式只有 Local EmployeeStore。

轉 Cloud 時先完成 whole-device Employee Transition；只有全部 identity／Email／credential／conflict 都整理完成後才 cutover。

Cutover 後：

```text
Cloud Employee = 唯一帳號 authority
Windows Local DB = 同步 cache + protected offline credential verifier
```

Cloud Mode 斷網時仍是 Cloud Mode Offline，不會復活舊 Local role／credential authority。這避免長期維持兩套帳號、兩套 role 與 Pending Y 暫時權限特例。

### 2.6 Cloud = Coordination Service，不是業務總開關

Cloud 主要提供：

- Workspace。
- Device。
- Employee／Role。
- Work Items。
- Audit。
- 同步狀態與必要的跨機協調／防重。

AMEGO 仍是發票、作廢、折讓官方結果的唯一準則；Cloud 不應變成第二套完整發票帳冊。

## 3. Whole-device Employee Transition

Device 建立／加入 Workspace 後先進入 `CloudTransition`，一次盤點全部既有 Local Employees。

Identity matching 使用 Employee No + Email；Name 只作顯示：

- Employee No + Email 都不存在中央資料 → 新 Cloud Employee；先驗證該 Employee 自己的 Email。
- Employee No + Email 都命中同一中央 Employee → 直接採用既有 Cloud Employee，不做 merge，保留中央 role。
- Employee No only／Email only／兩欄分別命中不同 Employee → pending conflict，由目前 Workspace SUPER_ADMIN 明確確認。

第一台 X 成為唯一 Cloud SUPER_ADMIN；bootstrap 已驗證 Recovery Email 直接作為 X 的 verified Email。既有 Workspace 新機的 Local SUPER_ADMIN Y 若是全新中央 Employee，Cloud role 預設 ADMIN；若精確命中既有 Employee，採既有中央 role。

全部 transition item ready 後才做一次性 cutover。

## 4. 離線與恢復

Cloud Mode 雲端暫時不可用且光貿正常時（含 timeout／503）：

- 使用最後一次成功同步的 Cloud Employee identity / role / enabled / credential verifier。
- 需要權限的操作仍在執行當下輸入 Employee No + Password。
- 不切回舊 Local EmployeeStore。

雲端不可達時無法得知最新 role／enabled／password；原降級使用最後可信 cache，恢復後由 authority 更新。光貿單獨不可達停用光貿功能；兩者不可達阻擋全部業務。純 Local 只依光貿連線決定正常／阻擋，詳見 CY_ID_INTEGRATION §14.2。

Workspace-wide 帳號異動全部 Online-only：

- 新增 Employee。
- Email / role / enabled / password。
- identity conflict resolution。
- SUPER_ADMIN transfer。
- Device / Workspace 管理。

如此避免產生 A、B 兩台離線各自改同一 Employee 後再嘗試 merge 的雙主模型。

## 5. 中央 Employee 管理

Cloud Employee account management 採 execution-time credential verification。

目前 V3 contract：

- 新 Employee：管理員帳密 re-auth + 新 Employee 自己的 Email OTP。
- 修改 Email：管理員 re-auth + 新 Email OTP，成功前舊 Email 不變。
- role：`ADMIN ↔ USER`，不可自改 role。
- enabled：不可自停用；SUPER_ADMIN 不可停用。
- password：本人可改自己；管理員可重設其他非 SUPER_ADMIN；SUPER_ADMIN 密碼只能本人改。
- `SUPER_ADMIN` 不得由一般 role update 建立或移除。

密碼明文不上 Cloud；Windows 先產生 PBKDF2 verifier，再經 HTTPS 更新中央 credential。

## 6. SUPER_ADMIN Transfer

SUPER_ADMIN 更換只走 dedicated transfer：

```text
X execution-time password re-auth
  ↓
OTP to X verified Email
  ↓
backend recheck X / Y
  ↓ atomic
X → ADMIN
Y → SUPER_ADMIN
Recovery Email → Y verified Email
```

Y 必須是 enabled ADMIN 且 Email 已驗證。

## 7. Cloud 最低必要資料

### Workspace

- workspace_id。
- display name。
- status。
- recovery Email / verification state。
- Employee revision / compatibility metadata。

### Employee

- stable employee_id。
- 4 碼 Employee No。
- name。
- verified Email。
- role。
- enabled。
- credential verifier / version。
- revision / timestamps。

### Device

- device_id / workspace_id。
- display name。
- Device Token hash。
- paired / revoked / last-seen metadata。
- client version。
- Employee authority transition state。

### Work Item / Audit

後續集中現有人工工作與跨機協調時，只保存必要識別、狀態與 audit metadata，不無差別複製完整發票 JSON / PDF / AMEGO payload。

## 8. AMEGO 資料責任

AMEGO 仍是發票／作廢／折讓官方結果唯一準則。

Cloud：

- 不自行宣告 AMEGO 官方成功。
- 不保存 AMEGO App Key。
- 不把完整 invoice / PDF cache 無差別鏡像到中央 DB。
- 可以保存跨機必要的 work item、idempotency、結果不明、audit metadata。

## 9. V3 後續實作順序

**現行版本邊界（本次只調整做事方式，不更動完成目標）：**

| 版本 | 原定產品目標 | 目前安排 |
| --- | --- | --- |
| V3.0／V3.1 | CYID／公司卡／災難復原；V3.1 原定的跨機處理目標未達成（手動回報 Work Item 不符需求，已於 V3.2.0 Build 2 移除，正確做法暫排 V3.3）；真人延期驗收獨立追蹤 | 正式 V3.1.0 已發布，未驗的真人項在 POST_RELEASE_ACCEPTANCE |
| **V3.2** | **完整折讓 A～H**：Local／CYID g0401、離線、g0501、官方同步、歷史／Audit、舊 UI 退役、真雙機驗收 | 依 V3_2_IMPLEMENTATION_PLAN 以 **4 個完整功能／驗收批次** 完成，禁止挪到 3.3 |
| **V3.3** | 既定「其他未完成項目」：非折讓多機 OrderID、防撞與一般 Work Item／Audit viewer、同步收斂等舊待辦 | 2026-12-28 核對：跨機上傳問題與多機 OrderID 撞號已於 WO-3.3.0 完成（V3.2.10 已發行，Cloud 0.9.20／schema 25）；Work Item viewer 與同步收斂已被取代；Audit viewer 不在 CYInvoice 做，員工帳號異動與超管轉移稽核改由 CYID／CYWEB 頁面查閱。V3.3.0 只待雙機實機驗收 |
| **後續大版本／延期** | 不同統編 Company／跨公司權限、對外相容／商業化與依需增強 | 原本延期或按需決策的目標不取消、不提前 |

以下 Phase A～E 係歷史**概念分類與架構依賴**，包含 V3.0 早期描述；當前具體做事順序請以 V3.2 現行計畫與 TODO 為準，不依這些舊 Phase 名稱拆 PR。


### Phase A — Identity foundation

目前已進入工程完成／驗證階段：

- Workspace bootstrap。
- Device identity / protected pending token。
- Pairing / Device Join。
- whole-device Employee Transition。
- central Employee authority + offline cache。
- conflict resolution。
- central Employee CRUD。
- SUPER_ADMIN transfer。
- API 1／capability compatibility；source Cloud 0.8.9、legacy schema marker 8／storage Schema 12。
- Identity Provider／Online authority freshness／Device inventory-revoke／crash-safe Cloud → Local reset。

9/29 staged development deployment 與 migration audit 已完成。剩餘是最新版 A/B/C／live OTP／invitation／transfer 人工驗收與 all-device-loss recovery；不重開已完成的四個 package。最新證據見 V3_1_HANDOFF.md；唯一進度表為 TODO.md。

### Phase B — 多機資料同步

- 既有 invoice list / query 模型接入跨機協調。
- recent 3-day sync / daily full sync 維持既定安全規則。
- optimistic revision / idempotency / pending work item。
- 不明結果不得盲目重送。

### Phase C — Work Item / Audit

集中：

- 作廢覆核。
- pending / failed / unknown。
- 人工折讓／折讓作廢過渡工作。
- 管理員結案。
- audit actor + Device + timestamp + safe result summary。

### Phase D — 正式折讓 API

此處是原始歷史相依描述；現行 V3.2 的 g0401、g0501 與 allowance number global uniqueness **仍為同一個完整交付目標**。截至 2026-10-21，g0401 的內部安全原始碼與 schema18 已建立，但 Cloud 折讓 API 旗標尚關閉、真交易及人工歸因仍待驗收；g0501 在 V3.2 E 完成，不能以歷史暫行流程替代。

2026-10-13 使用者決定：V2.6.19 已知的人工折讓逐筆歷史及狀態顯示缺陷，不再補修 V2 工作流程，待 V3.0 正式折讓與跨機 Work Item／Audit 一起重做。新流程需保存逐筆申請／處理 actor、時間、原因、含稅金額、官方結果／取消／行政結案等可稽核欄位，支援同發票多筆、跨裝置 revision／原子操作、未知結果保守處理、可驗證的舊資料遷移與 retention。此條為 V3 需求，不能把現行缺陷當作已修復，也不能以本地 resolved 狀態冒充光貿官方成功。

### Phase E — 未來 Company

只有真正出現多統編公司需求時才新增 Company migration / UI / scope。

## 10. 上線前必要驗證

- 在下一次需要 live 驗收／部署時核對 Worker／API／capability／storage 狀態；既有 9/29 Run #7 是歷史證據，不冒充即時健康檢查。
- Live Brevo Email OTP。
- A/B Windows whole-device transition 與 exact/new/conflict identity matrix。
- Central account CRUD / snapshot sync。
- Cloud Mode Offline execution-time auth / reconnect refresh。
- SUPER_ADMIN transfer。
- Device revoke / recovery。
- Multi-device business sync / Work Item 安全行為。

## 11. 後續大版本：多公司 Workspace

此區只保留擴充點，不列入 V3.0 工程範圍。

- 真正有志遠台北／台中等不同統編需求時，再新增 `companies`／Company entity 與 `company_id`。
- V3.x 單公司 Workspace 升級時，自動建立第一個 Company，既有公司相關資料全部歸到該 Company。
- 視實際需求再做 Employee ↔ Company 權限、Device 預設 Company、公司切換 UI、跨公司待辦／查詢／報表。

## 12. 對外雲端相容／開源準備

Cloud 功能與 API Contract 穩定後，撰寫技術中立的 **Cloud Integration Guide**。

Guide 只定義 endpoint、request／response schema、Device authentication、Employee authorization、錯誤碼、版本相容、reconciliation／idempotency 必要語意；不規定第三方使用 Cloudflare、D1、AWS、Azure、SQL Server、PostgreSQL 或其他技術。

## 13. 後續增強

- 一般員工／管理員忘記密碼的 Email self-service。
- MO 密碼安全雲端同步。
- 小型營運摘要：今日／本月開票張數與金額、待處理工作數、同步異常數。

AMEGO App Key 不列入雲端同步範圍，仍維持各電腦自行設定、Windows protected storage 本機保護。

工程工作依 repository／project governance 與當次使用者授權處理；正式 tag／Release 仍需另行明確 release 指示。
