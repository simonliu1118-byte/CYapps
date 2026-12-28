# 本機部署交接：介面測試執行位置（2026-11-25使用者指示）

V3.2.9 Build 3 已完成工程實作，本批未接觸正式資源。

- 後續部署及發行，不得在使用者電腦執行會反覆開啟／關閉視窗的自動測試，包括 WinForms `--startup-smoke-test`、封裝後啟動測試，以及會開啟主畫面、折讓詳情、設定、登入或預覽視窗的測試；不能因修改版號或最後驗證而再於本機重跑。
- 上述測試交由 GitHub Actions 的 Windows runner 執行，沿既有 Windows Build／Stable Release workflow 保留必要檢查；不能為避免本機閃窗而刪除、略過測試，或把未執行寫成通過。
- 本機僅進行不彈出應用程式視窗的檢查，例如來源掃描、靜態檢查、編譯、無介面的合成測試，以及當批已授權的 Cloudflare 前後查核與部署。隱藏啟動程序不保證其子視窗不出現，不能當作在使用者桌面執行上述介面測試的替代方案。
- GitHub 介面測試失敗時，查閱該次 CI 日誌、修正來源並交回 GitHub 驗證，不自動改在使用者電腦開窗重現。只有使用者之後另行明確要求本機介面驗證，才在其指定範圍執行。

以下歷史完成紀錄中的本機開窗測試是過往事實，不是後續部署的操作指令。

## 已完成：Cloud 0.9.20＋schema 25（V3.2.9 Build 3，2026-12-15）

依使用者當批指示，全部由 main `53618f0` 執行部署流程：
1. 前檢（Cloudflare MCP 唯讀）：d1_migrations 24 筆、最後 0024，新表不存在；裝置 5、折讓申請 4、發票作廢 0。
2. `deploy`＋`allowance_activation=disable`：Cloud 0.9.19→0.9.20（storage 24）；Workspace 1、裝置 5、CYID 正常、外鍵乾淨，checkpoint 2026-12-15T17:23:13Z。
3. 經 Cloudflare MCP 以單一請求套用 `0025_invoice_sync_issues.sql` 全文並登錄 `d1_migrations`（第 25 筆）；兩表兩索引的 SQL 長度與原始碼在本機 SQLite 建出的結果完全一致。
4. `deploy`＋`schema_upgrade=24:25`：storage 25，checkpoint 17:43:35Z。
5. `deploy`＋`allowance_activation=enable`：重新開啟折讓，checkpoint 17:45:13Z。
6. 後檢：migration 25 筆、最後 0025；`unknown_issue_requests`、`invoice_repair_issues` 皆 0 筆；裝置 5、折讓申請 4、發票作廢 0 不變。三次部署 log 掃描 D1／Worker 識別碼與 workers.dev 皆 0 筆。

桌面 V3.3.0 已於 2026-12-28 發行，沿用本次部署。剩餘：雙機真人驗收（工作單 §7）。

## 原部署計畫（已於 2026-12-15 執行，保留作為流程參考）：Cloud 0.9.20＋schema 25

本段為當時計畫。先確認授權、來源與 CI、共用額度、原 Worker 不可變版本與綁定、原業務 D1 0001～0024 及 marker 24，取得可還原的私有備份與回復證據。保留原 CYID、公司設定及 Secrets，不操作 CYID D1。不要讓 Build 1 與 Build 2 同時處理同一筆結果不明訂單。

1. 原部署 workflow 執行 deploy，allowance_activation=disable，schema_upgrade=none。回讀仍是 marker 24 且送出旗標皆關閉。
2. 維護者透過本機 Cloudflare MCP 在原業務 D1 僅套用一次 0025_invoice_sync_issues.sql，核對 migration 紀錄、兩張表、到期與未結案索引及外鍵。
3. DB 後驗通過才 deploy，schema_upgrade=24:25，allowance_activation=none。確認 Cloud 0.9.20、marker 25、原綁定與關閉狀態。
4. deploy，allowance_activation=enable，schema_upgrade=none。核對正常三旗標開啟、舊人工旗標關閉、原公司設定與綁定未變。前後驗不發真交易。

若有差異即停止，保留關閉狀態及復原證據。回退前先盤點未結案雲端案件，避免舊桌面重送。以下 0.9.19 為前版歷史，勿作為本批操作步驟。

## 歷史計畫：Cloud 0.9.19（V3.2.1，無 schema 變更）

V3.2.1 依光貿官方文件修正雲端兩處：發票作廢判斷補 B2B `A0501`（`amego-invoice-query.ts`、`amego-invoice-void.ts`）、折讓單號允許連字號。schema 仍 24，不需 migration；部署只需 `deploy`（`schema_upgrade=none`、`allowance_activation=none`）。部署、合併、發行只在使用者明確指示後進行。

## 已完成：Cloud 0.9.18＋schema 24／V3.2.0 正式發行（2026-12-11）

依使用者當批指示「直接部署合併發行」，全部由 main 執行 `cyinvoice-cloud-dev-deploy.yml`（canonical before→deploy→after），未在使用者電腦開窗測試：

1. 前檢：D1 23 筆 migration、最後為 0023，無 schema 24 表；未完成核准 0 筆，折讓作廢申請 0 筆（作廢互斥指紋缺口實際不受影響）。preflight 模式因 0024 未套用而依設計以 `MIGRATION_NOT_COMPLETE` 停止，未改動。
2. `deploy`＋`allowance_activation=disable`：暫停折讓並部署 Cloud 0.9.17→0.9.18（schema 仍 23）；Workspace 1、裝置 5、CYID 正常、外鍵檢查乾淨，checkpoint 2026-12-11T05:41:31Z。
3. 經 Cloudflare MCP 以單一請求套用 `0024_allowance_approved_outcomes.sql` 全文並登錄 `d1_migrations`（第 24 筆）。逐物件比對正式 schema 與 0001～0024 本機重建結果，除 `allowance_void_requests` 早於 0024 的既有字元差異外完全一致；0024 新增欄位文字相同。
4. `deploy`＋`schema_upgrade=23:24`：首次因部署腳本讀 `d1_migrations` 寫死 `LIMIT 23` 誤判未完成而在部署前停止（未改動）；以 [#672](https://github.com/simonliu1118-byte/CYapps/pull/672) 改為有界 `LIMIT 100` 並加測試後重跑成功，marker 24，checkpoint 05:51:44Z。
5. `deploy`＋`allowance_activation=enable`：重新開啟折讓，checkpoint 05:53:06Z。
6. 後檢：migration 24 筆、最後為 0024；`allowance_return_acknowledgements`、`invoice_void_requests`、`invoice_void_attempts`、`invoice_void_events` 皆 0 筆；`allowance_void_requests.original_invoice_fingerprint` 存在；既有折讓申請筆數不變。四次部署 log 掃描 D1／Worker 識別碼與 workers.dev 皆 0 筆。
7. [#659](https://github.com/simonliu1118-byte/CYapps/pull/659)、#672 合併後，由 main 發行 [CYInvoice V3.2.0](https://github.com/simonliu1118-byte/CYapps/releases/tag/cyinvoice-v3.2.0)（ZIP＋SHA-256）。

剩餘：兩台 Windows 與本機模式真人驗收（見下方原計畫第 5 點）。

## 原部署計畫（已於 2026-12-11 執行，保留作為流程參考）：Cloud 0.9.18＋schema 24（V3.2.0 Build 2）

本批為 [#659](https://github.com/simonliu1118-byte/CYapps/pull/659) V3.2.0 Build 2（Draft）。Cloud 0.9.18 在 0.9.17 之上修正核准後執行卡死，並新增系統退回待管理員確認（schema 24：`0024_allowance_approved_outcomes.sql`、只增不改表 `allowance_return_acknowledgements`、路由 `POST /v1/allowances/return-acknowledge`；2026-12-10 同一個 migration 另新增發票作廢跨機化的表 `invoice_void_requests`、`invoice_void_attempts`、`invoice_void_events`，欄位 `allowance_void_requests.original_invoice_fingerprint`，與路由 `POST /v1/invoice-voids/{create,approve,withdraw,status,detail,view,return-acknowledge}`，不新增旗標，沿用 `ALLOWANCE_API_ENABLED`＋公司設定金鑰；schema 未達 24 時這些路由回 503 `INVOICE_VOID_UPDATE_REQUIRED`）。schema 未達 24 時，雲端以 503 `ALLOWANCE_EXECUTION_UPDATE_REQUIRED` 拒絕新的折讓核准，因此**必須同批執行 migration 0024 並使用 marker `23:24`**（`cloud/scripts/deployment-preflight.mjs` 已接受 `23:24`，`.github/workflows/cyinvoice-cloud-dev-deploy.yml` 已有 `23:24` 選項）。V3.1.52 桌面搭配 0.9.17 仍可運作。尚未部署；部署、合併、發行只在使用者明確指示後進行。

獲當批部署授權後：
1. 前檢（唯讀）：確認 schema／marker 為 23、`d1_migrations` 為 23 筆且最後為 `0023_allowance_return_decision.sql`、無 schema 24 表；查 `allowance_applications` 與 `allowance_void_requests` 各狀態筆數及「核准但未完成」筆數，只回報數量，不貼內容；確認健康檢查、綁定與旗標。
2. 備份：記錄 D1 Time Travel 書籤，保存原程式與設定（沿既有加密保存方式），回復版本為 0.9.17。
3. 執行 migration 0024，marker 使用 `23:24`，沿原 before／deploy／after 流程部署 Cloud 0.9.18。
4. 後檢：schema／marker 為 24、migration 為 24 筆、`allowance_return_acknowledgements`、`invoice_void_requests`、`invoice_void_attempts`、`invoice_void_events` 存在且為空、`allowance_void_requests` 有 `original_invoice_fingerprint` 欄、健康檢查正常、正式 CYID／綁定／旗標不變、原資料筆數一致；不執行真實光貿交易。
5. 兩台 Windows 與本機模式驗收：發票作廢（A 電腦送出、B 電腦可見並由主管處理；與折讓互斥雙向確認），系統退回後原發票鎖定即解除、上傳問題顯示光貿原因、管理員「確認退回結案」後各台同步清除；核准後執行、狀態 91、查無原號等情境；本機模式「標記已解決」。

## 已記錄：Cloud 0.9.17 已上線（2026-12-10 唯讀核對）

2026-12-10 Claude 經 Cloudflare MCP 唯讀核對：原 Worker `cyinvoice-cloud-dev` 執行 Cloud 0.9.17，bundle 與 #659 Build 1 來源 `1f302b1` 的程式指紋相符，100% 流量。部署由使用者的 GPT 工作階段以本機 Cloudflare MCP 執行（確切日期未記錄，晚於 2026-12-06）；當時回報健康正常、schema／marker 23、原 D1、正式 CYID、25 個綁定及原旗標未變、部署前無卡住申請、D1 讀取 120 列、寫入 0，未執行 migration 或真實光貿交易。本次核對 D1：23 筆 migration，最後為 `0023_allowance_return_decision.sql`，無 schema 24 表；`allowance_applications` 4 筆（2 筆已核准且完成、2 筆撤回／退回），`allowance_void_requests` 0 筆，沒有核准但未完成的列。先前使用者測試的「V3.2.0 工程測試包」是 #659 的 CI artifact（Build 0），從未合併或發行；沒有 `cyinvoice-v3.2.0` tag／Release，main 在 V3.1.52 之後沒有 CYInvoice 合併。

## 已完成：跨機未結案折讓同步（Cloud 0.9.16，2026-12-06）

依使用者當批指示，本機 Cloudflare MCP 將原 Worker 更新為 Cloud 0.9.16，部署來源 `30465ddfa8bd702d5fc2967851bf550bb01c4147`，承接 100% 流量，線上健康檢查正常，程式與已驗證來源打包一致。schema／marker 23、23 筆 migration 紀錄、原 D1、正式 CYID、25 個綁定及原旗標前後一致；Cloud 0.9.15 回退版本可讀取，原程式、設定與 D1 Time Travel 書籤已加密保存並驗證可解密。本批 D1 查核讀取 124 列、寫入 0，健康檢查 2 次；未執行 migration 或真實光貿交易。上線後發現「核准未保存被永久鎖住」缺陷，由 0.9.17 修正。

# 已完成：Cloud0.9.15／V3.1.52 配套（2026-11-24）

#616 已合併，V3.1.52／BUILD0 已正式發布，發行來源為 `412f8ec46890cb3a9058af8feadd173f1391b19b`，發行 CI 成功。Cloud 0.9.15 的固定部署來源為 `abcf554809842973f218ee30d9dde484850d23b3`。見 [#616](https://github.com/simonliu1118-byte/CYapps/pull/616)、[正式 Release](https://github.com/simonliu1118-byte/CYapps/releases/tag/cyinvoice-v3.1.52) 與 [發行 CI](https://github.com/simonliu1118-byte/CYapps/actions/runs/45429582294)。

2026-12-06 唯讀查核確認原 Worker 仍由該版本承接 100% 流量，健康檢查回報 storage 正常及 schema 23。部署 marker 為 23，兩個身分綁定指向正式 CYID，原 D1 綁定及折讓旗標仍與部署紀錄一致。本次查核範圍為 Worker 部署設定及健康回應。

#602 的主要功能已由 #616 發行。剩餘兩項桌面行為已在 #657 合併為 V3.1.52 Build 1，原 #602 已關閉。雲端摘要沿用本機投影並逐欄處理缺值，Local 退回成功後沿用本機刷新。GitHub Windows Build（含啟動與封裝檢查）、Cloud Check 及 Governance Check 均通過。工程包搭配既有 Cloud 0.9.15，最新正式版為 V3.1.52。真人、DPI 與跨機驗收仍依原清單追蹤。見 [#657](https://github.com/simonliu1118-byte/CYapps/pull/657)、[Windows CI 與工程包](https://github.com/simonliu1118-byte/CYapps/actions/runs/47547373988) 與 [TODO](TODO.md)。

- 沿原canonical deployment-preflight完成before→deploy→after，原Worker Cloud0.9.14→0.9.15、單一不可變版本100%流量；線上bundle與固定Source一致，health平台版本吻合，storage=ok、CYID_ONLY、schema／marker23、migration history及FK核對通過。
- 原Workspace、5台Device、配對／邀請、雜湊與安全稽核連續性通過。正式CYID的兩個service binding、scope、Secrets繼承、Routes及全部設定保留；三個正常折讓旗標維持true，舊人工旗標維持關閉或未設定。
- 原0.9.14不可變版本、程式副本與雜湊、設定checkpoint及D1 Time Travel bookmark均在本機私有保存。Worker回退不還原D1；不自動重送、清Claim、改CYID或整庫還原。
- 本批使用者核准的停止界線為D1讀2000／寫0、服務請求12、管理API110。私有計量保留已取得SQL收據、一次本機收據保存失敗的保守讀取預留及共用帳號差額；共用差額不能全歸因本批，未為拆分用量重查。實際識別與完整紀錄不提交公開repo。
- 未套migration、未操作CYID D1、未新增資源、未做真光貿交易。正式入口的空內容POST探測被自動審查拒絕而未執行；權限拒絕案例採已通過的隔離測試，不能冒充正式角色正向驗收。真人業務與DPI驗收仍按唯一清單追蹤。

以下為歷史完成紀錄，不重跑。

# 已完成配套：V3.1.46／Cloud0.9.14 實際部署識別

2026-11-05本機MCP完成報告：固定程式Source `fb381f5140f92e240f1c405f5ad38ad5a3a5efc9` 已部署原Worker Cloud0.9.14、100%流量。canonical before／deploy／after、原Workspace／Device／雜湊與安全稽核連續性、migration history、FK、原服務／Secrets／scope／Routes／財務旗標及線上bundle SHA均通過。schema／marker23保留，無migration或真交易；只退役consumer APP_ENV並加入原生版本資訊綁定，健康回應不再含environment且平台版本ID與控制面承接流量版本一致。

本批用量在已公告停止界線內；實際計量、共享帳號差額、原0.9.13不可變版本／程式副本、Time Travel bookmark與原設定回復證據只留本機私有位置。未讀Secret值，未操作CYID D1、回復資料庫、重建／核准原案、清Claim或送真交易。使用者本輪另明確批准合併；以下「不合併／未部署」是上一個Source實作批次的歷史邊界，不是本輪最新授權。正式Release仍V3.1.0；本次未發布Release或覆寫桌面安裝。

以下保留實作前的部署方案作稽核參考；本次維護已完成，不重跑成功步驟。

## 歷史：V3.1.46／Cloud0.9.14 部署前方案

2026-11-05。使用者已批准APP_ENV修正程式；本批僅Source／合成測試／CI，**未授權或執行線上部署**。原PR #550；原Cloud0.9.13／schema23已完成部署回報保留。以下方案不重跑0023，不更改正式Release V3.1.0。

- 健康檢查與一般API移除CYInvoice的environment部署標籤。健康回應改為可選的deployment.versionId／createdAt，直接讀Cloudflare `version_metadata` 的 `CF_VERSION_METADATA`；沒有綁定的舊版本／本機回應明示未提供，不用自填字串補造。API_VERSION、schemaVersion舊相容標記與storageSchemaVersion部署marker保留；實際migration仍在部署查核時確認。
- 原deployment-preflight owner完整before／deploy／after沿用：before可盤點尚無版本資訊綁定的原0.9.13；程式上傳只退役原plain-text APP_ENV並明確加入CF_VERSION_METADATA，不從舊版本繼承版本值。新的平台綁定須完整回讀，健康回應的versionId須與控制面實際承接100%流量的版本一致。版本來源不符即停止，不能只看Cloud版本字串相同。
- 原Worker／業務D1／production CYID兩服務／entrypoint／scope、Secret繼承、Rate limits、Routes、schema／marker23與所有財務旗標保持；原checkpoint完整保留舊APP_ENV以供回復／漂移比對。CYID Provider自己既有的APP_ENV／健康契約未改；只退役CYInvoice consumer標籤，不刪CYID設定。光貿test／production仍由原申請保存的金融environment決定。
- 不增加健康檢查SQL或管理API、不讀CYID D1；部署核對使用原有控制面／健康請求。後續若交辦遠端更新，須按當批實際額度／有界資料量估算並取得新部署授權，不能沿用原0.9.13維護同意。本批不提供固定計費量保證。
- Windows原CloudClient／相容性owner讀新舊回應，原連線設定的詳細提示顯示平台版本／建立時間或未提供，不新增UI／輪詢。驗證涵蓋舊server、新server、移除APP_ENV、首次／後續版本資訊綁定、平台版本吻合／不符、原D1／CYID／Secret／flags連續性、原schema分段升級及健康檢查固定查詢量。
- 後續部署回復保留原0.9.13不可變版本與原完整checkpoint；Worker回退不回退D1。不重建／核准／重送原案、清Claim、合併或Release。實際服務識別、回復資料及用量留私有紀錄。

---

# 已完成：Cloud0.9.13／V3.1.45 Build1 配套

2026-11-05。Cloud0.9.13／schema23已依使用者指示完成部署，必要前後檢通過。部署程式Source固定為 `d8f236ee5a030f19c7a41b80802bad8576d36934`；後續文件提交不取代此身分。原有設定與身分綁定保留，折讓功能已恢復，可搭配V3.1.45 Build1進行真人驗收。

詳細收據、實際計量與回復證據僅留私有紀錄。沒有原案重試、財務測試、桌面覆寫、合併或Release。下列執行前規劃與歷史停點已由本段完成狀態取代，不得重跑成功維護。

---

# 現行停點：Cloud Source0.9.13／V3.1.45 Build1（未部署）

## 2026-11-05 已交辦部署（執行前準備）

使用者明確交辦Cloud配套部署。本批維護沿原deployment-preflight owner與同批私有checkpoint，分三段：以同一0.9.13 bundle暫停三個正常折讓旗標並保持marker22；對原D1套用唯一0023及migration history；保持旗標關閉執行22→23 marker更新；最後恢復原三個正常旗標true。每段均執行before／deploy／after，原Secret、D1、服務、scope、Routes及production CYID保留；舊人工旗標仍關閉或未設定。維護工具補上disable intent與schema23恢復，並且暫停階段只接受原marker對應的完整migration prefix，不把未套用0023視為完成。

預估直接D1讀4,000列、寫2,000列內，服務健康檢查20次內、控制面300次內。依共用用量及當批界線計量；資料核對有界、逐次保存進度、限流即停。先保存不可變原Worker版本與Time Travel bookmark；不自動還原D1、不讀明文憑證、不重建原申請、不核准或重送真交易。實際識別、計量與回復證據只保存私有位置。這是部署準備，完成需以後續實際收據為準。

2026-11-04：使用者核准實作同機流程。完整設計與實作契約見[唯一計畫](V3_2_IMPLEMENTATION_PLAN.md#2026-11-04-現行實作契約取代下方舊版介面及退回說明)。新增0023 migration原申請表的加密退回決定與時間、事件索引；須新批次明確維護指示才能執行。0.9.12純程式部署方案停止，不可用舊schema22方案直接部署0.9.13。本輪無遠端D1、Cloudflare或真光貿操作，舊維護與私有證據保留。

本次桌面需0.9.13／schema23配套才具備完整新詳情及退回；目前已部署0.9.11不冒充新版。未取得配套時安全停止主管新操作，已知同機資料仍可讀。部署仍須另行確認原Worker、原D1、綁定／Secrets／旗標、production CYID連續性、備份／可回復性、程式hash與新批次前後檢；不提供自動migration、回填授權、原案重建或重送。

下文0.9.12為歷史未執行候選；不得作為現行部署步驟。

---

# 本輪待配套：Cloud0.9.12／V3.1.45

> 2026-11-03文件釐清（無遠端操作）：2026-11-01本機MCP完整before／deploy／after證據確認，Source `55793669d842f89f42e4e81a384868b121a0f36d` 已部署原Worker Cloud0.9.11、100%流量；schema／marker22、CYID_ONLY及原設定保留。`IDENTITY`與`IDENTITY_AUTHORITY`均連已核准的 **production CYID**，原RPC entrypoint與scope保留。Invoice的 `APP_ENV=development` 仍是原部署標籤及預檢條件，與CYID provider環境、原申請保存的光貿交易環境分開；詳見 [環境說明](../cloud/README.md#environment-labels-and-last-verified-identity-target)。實際服務名稱／識別／收據留私有位置。本註記只引用既有部署證據，不宣稱今日重新遠端查證、不更新Worker或啟用任何功能；Cloud0.9.12待部署停點不變。

2026-11-01（Asia/Taipei）。原PR #550；使用者回報0.9.11已推送、原申請可送出及確認完成。本批0.9.12尚未部署，未重跑遠端後驗或原申請。指定Source以完成報告固定SHA與同SHA必要CI為準。

- 本輪沿原allowances/detail handler新增原單號查找：依原公司／環境／單號Ledger定位已送出的申請，再核對原發票，保留原主管驗證。回傳原加密申請與Grant的原因、人員及商品；不擴張Device最小同步摘要，不建立第二套authority，不改財務送出／成功判定。
- 桌面V3.1.45合併同單號歷程為一列「折讓」與短狀態，查證技術資料留詳情／原SQLite稽核；處理中使用完整詳情。這是顯示去重，沒有刪除正式資料。
- 原Worker0.9.11→0.9.12仍循canonical before／deploy／after與新私有checkpoint，先確認實際現行版本；schema／marker22、history、原Bindings／Secrets／Routes／CYID scope與旗標保留。沒有migration、activation、CYID D1操作或真交易。工程包只給GitHub連結，不下載或覆寫原安裝。
- 如由使用者另行交辦部署，沿原有界前後檢估算直接D1讀1200／寫0、服務8、控制面90，停止界線2000／0／12／110；先對照當批方案與共用餘額，限流即停。完整雜湊／安全稽核與線上程式查核仍依該批明確授權，不將過去單批同意視為持續授權，不重跑成功收據；私有計量與識別不公開。
- 後驗應核對指定Source bundle、Cloud0.9.12／storage=ok／CYID／storageSchemaVersion22與原綁定連續性。回退保留原不可變程式與私有checkpoint，Worker回退不回退D1，不重建、重新核准或重送原案。

以下0.9.11段落為歷史交付，已由使用者回報推送；不得再當本輪部署指令。

---

# 歷史配套：Cloud0.9.11／V3.1.44 Build4

2026-10-29原交付紀錄（Asia/Taipei）。原PR #550／同分支；當時0.9.11尚未部署，原Worker0.9.10已完成；後於2026-11-01取得使用者成功回報。指定程式Source為 `55793669d842f89f42e4e81a384868b121a0f36d`，不以浮動HEAD或後續文件提交代替。

- 小數解析改讀原JSON numeric token，仍用原七位規則與BigInt；原申請字串、加密內容、requestHash、Grant、Ledger不修改。既有C#產生的numeric小數草稿可由同一reader讀取，不新增格式版本或回填；g0401沿原owner只加已核准號碼，所有numeric token原樣，不轉成字串或先經JS Number重算。
- 三組實際桌面BuildDraft合成fixture由C#與workerd同時驗證；七位精度、正負／範圍、原發票／買受人／逐項／稅額／總額、3xx拒絕與未知不重送保持。沒有新表、migration、排程、fallback或第二套財務owner。
- 工程包只給GitHub連結，不再次下載、不覆寫原EXE／Data。原Worker0.9.10→0.9.11更新仍循canonical before／deploy／after及新私有checkpoint；schema／marker22、history、原Bindings／Secrets／Routes／CYID scope、三正常旗標true與兩舊人工旗標關閉全保留，不做schema-upgrade、activation、DDL、DB匯出或CYID D1操作。
- 後續部署估算直接D1讀1200／寫0、服務8、控制面90，停止界線2000／0／12／110；按當批方案與共用餘額執行有界查核，限流即停。完整雜湊／稽核及線上程式查核遵守該批明確授權，成功收據沿用，不弱化原檢查。私有計量與識別不公開，不將共享差額當作本批完整計費量。
- 後驗須為Cloud0.9.11／storage=ok／CYID／storageSchemaVersion22、線上bundle吻合指定Source。原不可變0.9.10及回復checkpoint保留；新reader不改儲存格式，但舊版仍會拒絕numeric小數，不能把降版當修好。Worker回退不回退D1，不自動還原、清Claim、重建或重新核准原案。
- 真人詳情／財務仍待配套後驗收；本批合成測試不送真光貿，不以正常合成POST當成財務成功。

---

# 已完成：Cloud0.9.10／V3.1.44 Build3

本機完整完成報告已核對：固定Source `27abeffe58b8921cd65a53c545cf7291188a5a27` 已更新原Worker0.9.10，100%流量；canonical before／deploy／after、線上bundle、health、身分／稽核／FK與全部綁定連續性通過。schema／marker22與history不變，原三正常旗標true、兩舊人工旗標關閉，無migration、CYID D1操作、真交易、合併或Release。私有原碼副本／Time Travel bookmark及回復證據保留，本批未再次下載工程包。維護已停止，不重跑或以原失敗申請補證據。

以下為0.9.10原交付步驟的留存紀錄，已由上述本機報告確認完成，不再作待執行清單。完整程式Source固定為上述SHA，不以浮動HEAD或後續文件提交代替。

- 本輪直接修原7個AMEGO adapter的redirect:error→manual，明確拒絕3xx；g0401／g0501仍unknown_result、不重送，不變財務權威。原npm test增加固定Wrangler／workerd的78項原生合成檢查，非Node transport模擬，無外部服務存取。
- 工程包只提供GitHub下載連結，不再次下載到outputs、不自動覆寫原EXE／Data或啟動原安裝。
- 原Worker0.9.9→0.9.10更新只沿canonical deployment-preflight及新的私有checkpoint執行before→deploy→after；schema／marker22、history0001～0022、三正常旗標true、兩舊人工旗標關閉及原Bindings／Secrets／Routes／CYID scope全保留。無schema-upgrade、migration、DDL、匯出、activation、新Worker／D1或CYID D1操作。
- 後續部署沿原有界前後檢估算直接D1讀1200／寫0、服務請求8、控制面90，停止界線2000／0／12／110；當批先查方案餘額、限流即停，不沿用前批額度例外或為拆分帳號歸屬補查。私有雜湊／稽核／線上程式查核依該批明確授權範圍，原成功收據保留，不弱化檢查。
- 更新後核對線上bundle與固定Source一致、health Cloud0.9.10／storage=ok／CYID／storageSchemaVersion22；無憑證拒絕只驗拒絕邊界，不重做原案或送真交易來補證據。原不可變0.9.9與私有回復檢查點保留，Worker回退不回退D1，不解鎖Claim、不自動還原或重送。
- 修正版的真人詳情與財務驗收仍待使用者操作。Workers合成成功不代表已部署或真光貿成功；原始更早失敗不可直接推定只有這一原因。

---

# Cloud0.9.9部署完成／V3.1.44 Build2

2026-10-28（Asia/Taipei）。原PR #550／同分支；**指定程式Source `d7fa81e42b8eb35fba98f2475a7ac7bfa7b9a899` 已完成原Worker0.9.8→0.9.9部署，單一版本100%流量。** canonical before／deploy／after、線上app.js大小與SHA-256、health、schema／marker22、原身分／稽核指紋與FK、全部綁定及原旗標均通過。後續文件提交不取代此程式Source。維護停止，不重跑；本輪未重新核准或查詢原申請詳情、未送真光貿交易、未合併／Release。私有收據、資源識別、回復檢查點及帳號計量只留本機工作目錄。

兩項自動審查停點（憑證衍生雜湊、線上程式雜湊核對）取得使用者本批明確授權後才接續；已成功唯讀收據及累計用量沿用，沒有重跑、繞過或弱化原檢查。每表101筆含超限偵測，超過100停止；沒有讀明文憑證或操作CYID D1。直接操作在原停止界線內，完整帳號差額不能歸因本批，直接SQL不等於完整計費量；不為歸屬補查。

## 已完成部署步驟（留存，不重跑）

1. 同SHA的Build2必要CI與工程包已於交付核對，使用者已使用Build2。本次部署未再次下載工程包、未自動覆寫原EXE／Data或啟動原安裝。
2. 已循canonical deployment-preflight，以原Worker、原D1、同Source及新的私有checkpoint完成before→deploy→after，只更新0.9.8→0.9.9程式。沒有schema-upgrade、migration、DDL、匯出或allowance-activation意圖。schema／marker22、history0001～0022、三正常旗標true、舊兩旗標關閉及原Bindings／Secrets／Routes／CYID scope全保留；不新增資源、不改CYID D1。
3. 沿原owner有界核對；預估直接D1讀1200／寫0、runtime8、控制面90；本批停止參考2000／0／12／110。依既有規則核對當批額度，不延用前批例外；限流立即停止，不為拆分共用帳號歸屬補查。實際用量、差異、回復證據私有交回，公開只放遮罩摘要。
4. 已核對線上bundle與指定Source一致，health Cloud0.9.9、storage=ok、identityProvider=CYID、storageSchemaVersion22；三項無憑證拒絕檢查均401／DEVICE_INVALID，不含交易內容，不冒充正向驗收。不用原失敗申請重新核准來補證據，不清Claim或資料，不合併／Release／真交易。
5. 原不可變0.9.8版本與私有checkpoint保留。原schema22並未改變，但0.9.6舊reader仍不能當新姓名資料的直接回退；Worker回退不回退D1，不自動整庫還原。背景核准後使用原Grant authority snapshot與既有私有撤權服務，不依賴已登出的真人Session。

## 本輪驗收及log

使用Build2配套Cloud0.9.9，先驗詳情失敗明示「讀取折讓詳情失敗」、原申請狀態保持、每日及單筆log包含detail階段與officialQuery安全診斷。與舊Cloud0.9.8搭配時只可取得舊Cloud原有診斷，不能宣稱已有新底層分類。原失敗根因仍未證實；不要為補證據重新核准或送交易。其後同機完整流程仍按唯一計畫真人驗收，核准保存後由原coordinator與runtime/sync完成。

程式同目錄`log`保留JSONL，可直接壓縮私下交回。新officialQuery只含固定endpoint／phase／failureKind／errorName／transportCode與有界elapsedMs／HTTP／providerCode／responseReceived；沒有可辨識證據就記unknown，不傳原始例外message／cause／stack。原日誌輪替、保留期、舊證據唯讀匯出及寫入失敗提示保持。原始識別、帳號計量與備份只留私有。

## 已完成：Cloud0.9.8／Build1（不重跑）

2026-10-28本機完成報告確認Source `262741c613a5862d43c9e50f7fc84e773fdbee4f` 已更新原Worker0.9.8、單一版本100%流量；canonical before／deploy／after、線上bundle、health與身分／綁定連續性通過。schema22／marker／history、原旗標及設定保留，沒有migration、新資源、真交易、合併或Release。Build1包已核對留存，真人完整財務流程仍待驗。私有收據與回復證據不公開，本輪只歸檔報告，沒有重新連線維護。Build1最新log證明詳情HTTP409／OFFICIAL_QUERY_UNAVAILABLE，不能據此推定TLS或逾時根因。

---

# CYInvoice Cloud 0.9.7原Worker更新完成摘要／維護索引

更新：2026-10-28（Asia/Taipei）。原PR #550／`cyinvoice/feat-v32-de-void-coordination`，工程V3.1.44 Build 0／Cloud0.9.7；正式Release仍V3.1.0。**使用者已由本機對話交回完成報告，遠端維護已停止，不重跑。** 本頁依該報告歸檔遮罩摘要，本對話未重新連線Cloudflare；私有設定、完整資源識別、帳號計量、checkpoint、備份與回復收據不提交Public Git／PR。

## 本機已完成（2026-10-28）

- 指定並實際部署Source：`29b65ab21a01bd7759b0955ad68ff059948ef473`。原Worker0.9.6→0.9.7，單一版本100%流量；原canonical deployment-preflight、同Source與專用私有checkpoint的before→deploy→after均通過。無schema-upgrade或allowance-activation意圖。
- schema及marker22，history精確0001～0022且前後相同。無migration、DDL、DB匯出、回填、還原、新Worker／D1或CYID D1操作；原身分／稽核指紋、FK、Bindings、Secrets繼承、Routes及服務scope保持。
- API／g0401／g0501三正常旗標維持true；舊MANUAL_REVIEW／EXTERNAL_COLLISION維持未設定、關閉。沒有重新啟用舊人工路徑。
- 線上bundle與指定Source完整建置一致；health為Cloud0.9.7、storage=ok、identityProvider=CYID、storageSchemaVersion=22。legacy schemaVersion8不是實際D1版次。無憑證create／approve／void-approve均401／DEVICE_INVALID；只證明Device拒絕有效，不代替正向角色或真光貿驗收。
- 同Source的[Windows run1076](https://github.com/simonliu1118-byte/CYapps/actions/runs/40546364833)、[Cloud](https://github.com/simonliu1118-byte/CYapps/actions/runs/40546364838)、[Governance](https://github.com/simonliu1118-byte/CYapps/actions/runs/40546365002)、[Development預檢](https://github.com/simonliu1118-byte/CYapps/actions/runs/40546365016)成功。CI實際部署job skipped；實際更新由本機MCP完成，本機TypeScript、完整Cloud隔離測試及dry-run通過。
- `CYInvoice_V3.1.44_engineering-run1076.zip`已由本機下載並核對[Artifact12752164809](https://github.com/simonliu1118-byte/CYapps/actions/runs/40546364833/artifacts/12752164809)一致、ZIP路徑／VERSION3.1.44／BUILD0及不含runtime資料。原EXE／Data未覆寫，工程包未執行或安裝；使用者須使用新版程式進行驗收。
- 本批直接操作計數及預估差異由本機私有收據保存，已記錄直接操作低於原估與各自停止界線。直接SQL不是完整計費量，共用帳號差額不能全歸因本批，不能宣稱完整計費read已獨立證實低於參考上限；不為拆分歸屬再查遠端。
- 未重盤Local舊資料，不把前批限定快照的0筆外推目前全域；未知申請仍按原ID查回。無真光貿交易、PR合併或正式Release。本報告不延伸授權後續維護、回復或財務操作。

## 變更與資料相容界線

- 0.9.7直接修正原allowance owner：稽核trigger會增加D1 `meta.changes`，原本等於1的成功判定可能在提交後錯回409；改為正整數，原SQL主鍵／CAS及權限不放寬。來源驗證依官方D1 `changes`定義及隨Wrangler的Miniflare D1 worker `total_changes()`差值，SQLite隔離測試重現；本對話沒有連線真D1探測。
- 新申請人姓名由已驗證CYID principal保存至原加密envelope，核准姓名存原Grant snapshot；不新增表或schema，不送到光貿，不放入Device最小摘要。新reader可讀舊3欄envelope與新可選requester欄；舊資料不造假補姓名。
- **新增具姓名的請求後，舊0.9.6嚴格reader可能拒讀新envelope。不能僅因schema仍22就直接降版。** 回退前先評估新申請／Grant／未知Ledger／Claim與新格式，選擇可讀新資料的修正版；不得改寫舊authority、解除Claim、財務重送、自動還原D1或反向migration。Worker回退不回退D1。
- Windows送出成功立即投影原待辦；回覆不明只做一次原ID查回，不重做create。未知保留原上傳問題與診斷；啟動／既有同步恢復舊版僅marker的申請。舊版已提交的同ID申請不能另建一筆。

## 使用者測試重點

使用V3.1.44配套原Worker0.9.7：一般員工提出折讓應立即顯示「等待主管核准」並進原待辦；主管核准才執行。核對CYID申請／核准姓名與實際身份、詳情及歷程、清單欄位、帳密同列；使用者先前公司卡驗收維持。測試票應取得今天及前兩天原日期識別碼發票（含作廢），不查無識別碼陌生票；正式保留期不變。原未知申請只查回，不能為測試清Claim或刪原資料。其他未驗財務項仍依唯一現行計畫；雙Windows真人完整驗收延期決議不變。

---

# 歷史完成紀錄：Cloud 0.9.6啟用與限定舊案盤點

更新：2026-10-27（Asia/Taipei）。原PR #550／`cyinvoice/feat-v32-de-void-coordination`；工程V3.1.43 Build 0；正式Release仍V3.1.0，未合併或發布。

**使用者已交回本機MCP完整完成報告，遠端操作已停止。** 本頁只歸檔可公開摘要；本對話未重新連線Cloudflare。實際私有收據、完整資源識別、備份、設定、checkpoint及回復證據均保留本機，不提交Public Git／PR。產品範圍及驗收唯一來源仍為[V3.2現行計畫](V3_2_IMPLEMENTATION_PLAN.md)。

## 完成的部署與旗標

- 指定並實際部署Source：`25ae151ed880cb6256a4cc1e01ce499145a802b7`。原Worker Cloud 0.9.6、單一版本100%流量；原不可變0.9.5版本保留。
- 沿原canonical deployment-preflight，以deploy＋`CYINVOICE_ALLOWANCE_ACTIVATION=enable`、相同Source與專用checkpoint完成before→deploy→after。無schema-upgrade意圖、migration或DDL；schema／marker維持22，history精確0001～0022。
- 線上app.js為329377 bytes，SHA256 `374f279974a0e3d43b7a1959c1742f3c6d03ee99f4c8a0742564957487462d00`，與指定Source建置一致。health為Cloud 0.9.6、storage=ok、identityProvider=CYID、storageSchemaVersion=22；legacy schemaVersion=8不是D1版次。
- 原Company Settings及加密綁定、CYID／D1／scope／Secrets繼承／Routes及其他vars保留；只新增兩個正常送出旗標變數。APP_ENV保持原值，交易環境由原申請保存。未新增Worker／D1、未直接操作CYID D1。

| 旗標 | 本機完成報告確認結果 |
| --- | --- |
| ALLOWANCE_API_ENABLED | true |
| ALLOWANCE_G0401_SEND_ENABLED | true |
| ALLOWANCE_G0501_SEND_ENABLED | true |
| ALLOWANCE_MANUAL_REVIEW_ENABLED | 未設定，關閉 |
| ALLOWANCE_EXTERNAL_COLLISION_ENABLED | 未設定，關閉 |

無憑證、無交易內容的create／approve／void-approve入口均401／DEVICE_INVALID，已不再是503／ALLOWANCES_NOT_READY。結合旗標及bundle回讀，證明功能已啟用並保留Device拒絕；不能當成正向角色或真光貿流程驗收。MCP未使用真Device Token、員工密碼、公司卡或財務內容，真光貿交易為0。

## 同批舊資料及入口收尾

- 指定桌面安裝的原Data已在程式未執行時完整備份，以DPAPI CurrentUser加密；記憶體解密逐檔核對並實際還原SQLite，quick_check／FK通過。盤點僅讀備份副本，未啟動App或執行bootstrap／migration；前後原Data雜湊、檔案數不變，原EXE及登入設定未覆寫。跨Windows使用者解密未驗。
- 該快照只有已找到的測試帳戶同步索引；未核准草稿、已核准Local metadata／Ledger、舊pending／Cloud提交marker、未知Void Claim、歷史處置及財務稽核等當次查詢分類均0。**此結果只適用該份快照，不能推定其他安裝、裝置、未提供正式帳戶或未盤點表也為0。**
- 原業務D1申請、核准、Ledger、作廢申請、Void Claim、Void attempts六表完成主鍵有界唯讀盤點，當次均無舊案；其他表不因此記0，原稽核及身分歷史保留。
- 本批沒有可逐筆收尾的既有財務案；未DELETE、回填authority、解鎖Claim、改寫投影或假造官方完成。舊案若再出現，仍沿原owner及證據查回，不按同號／同金額猜測，不跨權威重送。
- 舊「已人工完成」入口與直接結案方法已從同Source及V3.1.43工程包移除，沒有另一套待辦。**原桌面EXE未自動更新，使用者需使用已交付V3.1.43工程包，才會看到新版入口及環境投影修正。** 不更動舊發票清理政策。

## Source CI與工程包

指定完整SHA的[Windows](https://github.com/simonliu1118-byte/CYapps/actions/runs/40230081363)、[Cloud](https://github.com/simonliu1118-byte/CYapps/actions/runs/40230081307)、[Governance](https://github.com/simonliu1118-byte/CYapps/actions/runs/40230081258)及[Development預檢](https://github.com/simonliu1118-byte/CYapps/actions/runs/40230081257)均成功。Development實際部署job skipped；實際部署由本機MCP完成。Cloud Windows畫面smoke同SHA失敗job重跑後成功，未更改120秒上限。

本機TypeScript、完整Cloud隔離測試及Worker dry-run通過，含交易環境保存／恢復、一次核准、25次明確拒號、未知不重送、有限作廢重試、舊案只查回與精確投影；合成案例不代表真人已測。正式規則／CYID契約未改，共通2.10.0與AITeam main一致，CYID Consumer Impact: NONE。

工程包`CYInvoice_V3.1.43_engineering-run1073.zip`已由使用者本機下載保存，不依賴Artifact保留期限；[原Artifact 12612925250](https://github.com/simonliu1118-byte/CYapps/actions/runs/40230081363/artifacts/12612925250)為81177580 bytes，SHA256 `d4ddde799e93cde25b9ca951e0573a67c63e21d46b49f7893c0c992d9d1b4256`。本機已核對與原Artifact一致、ZIP路徑安全及VERSION=3.1.43／BUILD=0，未執行或安裝，不含Data，不是正式Release。

## 用量與回復界線

本機已依該批另行同意的用量及有界盤點範圍完成，實際直接D1 SQL、runtime、控制平面及Local副本查詢量與預估差異已在使用者完整報告／私有收據交回，已記錄作業均在該批上限內。本次文件歸檔沒有新增Cloudflare讀寫或請求。

直接SQL meta不是完整計費read；共用帳號差額包含其他服務／runtime內部SQL及延遲，不能全歸因本批。原報告未能獨立證明本批完整計費read精確值或是否低於參考上限；維護已停止，不為拆分計費重跑查核。

本批未重新匯出D1，歷史schema22備份不宣稱涵蓋後續新寫入。若啟用後停送／回退，先評估新申請、未知Claim及設定變更；Worker回退不回退D1，不重跑0017～0022、不自動整庫還原。本頁是完成紀錄，不是重做部署、盤點或回復的指令。

## 已完成維護索引

以下為已歸檔維護的來源索引，取代過時的待執行／暫停清單；完整備份、實際還原及逐筆操作收據仍留本機私有。這些歷史狀態不覆蓋上方Cloud 0.9.7現況，也不是重新套migration或部署的指令。

| 作業日 | 已完成範圍 | 指定Source | 結果 |
| --- | --- | --- | --- |
| 2026-10-22 | schema18→19→20 | `cf6f4e282090e8a96d9358b8a33214f6df665279` | 0019／0020各成功一次；對應備份實際還原、DB後驗及marker更新完成 |
| 2026-10-22 | schema20→21 | `83e7b691fc494186e7a0d373654c888e83874fde` | 0021成功一次；備份實際還原及原Worker marker21完成 |
| 2026-10-23 | schema21→22／Cloud 0.9.4 | `16f6a6ce03681b157ceec2805657d3a409935221` | 0022成功一次；備份實際還原及原Worker marker22完成 |
| 2026-10-26 | Cloud 0.9.4→0.9.5 | `cff89085adb72536437ba2edc88b3d21d056de5a` | 僅程式更新；schema22、原綁定及當時關閉旗標保留 |
| 2026-10-27 | Cloud 0.9.5→0.9.6 | `25ae151ed880cb6256a4cc1e01ce499145a802b7` | 僅程式與已授權正常旗標更新；schema／marker22，限定舊案盤點完成 |

| 2026-10-28 | Cloud 0.9.6→0.9.7 | `29b65ab21a01bd7759b0955ad68ff059948ef473` | 原Worker程式更新完成；schema22、原正常旗標及綁定保留，未重盤Local |

## 剩餘真人驗收

以已下載V3.1.44工程包配套Cloud0.9.7及使用者自行設定的公司卡，驗收真實金鑰可用性、角色正向操作、主管一次核准後自動配號／送出／查回、正常等待／異常分類、斷線重啟、診斷與g0501有限重試。不能以旗標、無憑證拒絕或合成測試代替真人財務結果。

公司卡選取／編輯／同步／重啟取卡的既有使用者驗收保留。雙Windows／不同Device真人驗收依既定決議於V3.2上線後補做，不新增上線阻擋條件。V3.2尚未全部業務驗收完成；PR未合併、正式Release仍需使用者當次授權。
