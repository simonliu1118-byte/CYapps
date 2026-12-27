# CYPriceDesk TODO

> 本文件是唯一目前進度與待辦入口，不是永久規則來源。各版完成內容見 `CHANGELOG.md`，需求與驗收見 `docs/work-orders/`。

## 目前基準

- 正式站：**V1.13.5（Build 0）**（https://price.chihyuancm.com/），2026-12-27 由 #732 合併並部署；D1 已套用 `0001`～`0011`。
- V1.4.0 內容：介面改版（統一查價、三平台售價比價、單張多線走勢圖、待確認頁、手動比價），見 [`WO-1.4.0.md`](docs/work-orders/WO-1.4.0.md)。專案規則目前為 governance 2.3.68。

## 待辦

### V1.19.0 兩張圖並排（2026-12-28，接在 V1.18.0 之後）

- [ ] 使用者同意後合併、部署（沒有 migration）。部署後用電腦和手機各看一次：逐筆確認的並排圖、候選商品的小圖、頁面沒有左右捲動。
- [ ] 確認蝦皮、momo、酷澎的圖片都讀得到（賣場可能不讓別的網站顯示圖片，讀不到時畫面會寫明）。
- [ ] 試跑：挑 10–20 件，至少 5 件市場上真的有同款；使用者在「看圖算進來的」逐筆核對後，再決定要不要全部開啟。

### V1.18.0 交給 GPT 看圖（2026-12-28，接在 V1.17.0 之後，預設關閉）

- [ ] 使用者同意後合併、部署（migration `0015`）。部署後看圖判斷仍是關閉，同規格、待確認筆數應相同；確認部署步驟「Create the vault key when missing」成功而且沒有印出內容；查價照常每 10 分鐘一次。
- [ ] 使用者在「資料庫」頁按一次連接。`dot` 要出現在 GPT 清單裡；沒有的話先在 Offhand 接上。
- [ ] Offhand 的 `add_task` 回應格式沒有文件，程式兩種寫法都認，認不出時用批號找回；第一次實際送出後核對。
- [ ] CY Web 有商品照後，先試跑 10–20 件。Offhand 裡做完的任務要人自己清（程式不能刪，上限約 5,000 個）。

### V1.17.0 看圖判斷的資料和規則（2026-12-28，接在 V1.16.0 之後，預設關閉）

- [ ] 使用者同意後合併、部署（migration `0014`）。部署前後同規格、待確認筆數應相同。

### V1.16.0 商品照（2026-12-28，接在 V1.15.0 之後）

- [ ] `governance/*` PR：`PROJECT_RULES.md` 的 CY Web 固定欄位加上「封面照」，需使用者同意；同意前不合併本版。
- [ ] 使用者同意後：先部署 CY Web V0.34.40，再合併、部署本版（migration `0013`）。
- [ ] 部署後拿一件 CY Web 已有照片的商品，看商品詳情出現同一張照片；「缺商品照」篩選的件數合理；電腦與手機各看一次。

### V1.15.0 拿掉 Grok（2026-12-28，接在 V1.14.0 之後）

- [ ] 使用者同意後合併、部署（無 migration）。部署前後各記一次人工判斷、頁面核對價、價格確認、價格紀錄的筆數，應相同。
- [ ] `governance/*` PR：`PROJECT_RULES.md` 拿掉兩條 Grok 規則（機器寫入例外、機器憑證保管），需使用者同意。
- [ ] 部署後刪除 GitHub Environment 與 Worker 上的 `GROK_WEBHOOK_URL`、`GROK_WEBHOOK_TOKEN`、`GROK_API_TOKEN`（拿掉部署步驟不會刪掉已設定的值），並停掉 Grok 那邊的 routine。
- [ ] 下一版：匯出 `grok_tasks`、`grok_task_items`、`grok_questions` 備份後，以 migration 刪表，同時拿掉 `trash.js`、「資料庫」頁與 `tests/trash.test.js` 裡的這三張表。

### V1.14.0 修好查價來源、只比有網路價的商品（2026-12-28）

- [ ] 使用者同意後合併、部署（migration `0012`；`fetcher/` 合併 `main` 就會更新）。
- [ ] 部署後確認：人工判斷筆數不變；下一輪查價後「操作紀錄」有「沿用判斷」；自家蝦皮不在候選；列表的「這次沒找到」與提醒顯示正常（電腦與手機）。
- [ ] 比對同一賣場的圖片網址隔天是否相同（`latest_candidates.image`）；會變也能用標題＋賣家接回，但要知道多常發生。
- [ ] 後續步驟：拿掉 Grok（V1.15.0）、商品照（V1.16.0）、看圖判斷的資料和規則（V1.17.0），每步一個 PR。

### V1.13.3–V1.13.5 共用目錄、深色、緊密表格（2026-12-27，已部署）

- [x] V1.13.3 左邊目錄與 CY Web 對齊（#729）；V1.13.4 左邊目錄、深淺色切換改用 CYID 共用元件，新增深色（#731）；V1.13.5 清單全部改緊密表格，手機不用大卡片（#732）。
- [ ] 使用者在正式站看實際資料：追蹤商品、查價、待確認、商品詳情（電腦與手機），長品名與多筆時是否仍好讀。
- [ ] `tests/ui.test.cjs`（不在 CI）示範資料筆數過期，跑不完；下次改介面時更新。

### V1.13.2 降低 D1 讀取量（2026-12-26）

- [x] 合併、部署（migration `0011`，2026-12-27）。
- [ ] 部署後隔天在 Cloudflare 看 cypricedesk 資料庫一天的讀取量（預期約 20 萬列以下），並在正式站確認追蹤商品列表的「最後成功」時間和部署前一樣、鈴鐺整點更新。

### V1.13.1 共用帳號選單（2026-12-21）

- [x] 合併、部署（2026-12-21）。
- [ ] 在正式站確認右上角選單（超級管理員金、管理員銅、一般使用者灰）、手機寬度只剩頭像、登出正常。

### V1.13.0 頁面核對價（2026-12-14）

- [x] 合併、部署（migration `0010`）。
- [ ] 部署後在 A00194 記錄：酷澎 200 片 2 盒 $180、3 盒 $250，4／5／6 盒組標「頁面上已沒有」；蝦皮為你好改判同規格並記頁面價 $108，刪掉重複的手動比價；看兩個平台的新中位數；手機寬度。

### V1.12.0 自家賣場與換算（2026-12-14）

- [x] 合併、部署（migration `0009`，2026-12-14）；部署後在正式站用 A00194 走一遍：酷澎 $130 那筆標成自家賣場、蝦皮多規格候選逐筆判斷，看平台卡的「含換算」與中位數；手機寬度。
- [ ] CY Web 鈴鐺要不要也標「含換算」：需改 CY Web（目前只收品號與雜湊）。

### V1.11.0 CY Web 連動第二階段：通知（2026-12-14）

- [ ] 審查兩個 PR：chihyuan-web V0.33.29（`PriceDeskNotifier`、鈴鐺、migration `0103`）、本 repo V1.11.0（`CYWEB_NOTIFY`），以及 governance PR（`PROJECT_RULES.md` 加 `CYWEB_NOTIFY`）。
- [ ] 使用者同意後依序：合併並部署 CY Web（套用 migration `0103`）→ 合併 governance → 合併並部署價格觀測室。
- [ ] 部署後驗收：列表紅字改看中位數；A00194 這類比市場中位數貴 5% 以上的連動商品，10 分鐘內出現在有商品權限的管理員鈴鐺；點了開價格觀測室那一件、鈴鐺消失；一般使用者看不到；手機寬度。

### V1.10.0 CY Web 連動第一階段（2026-12-13）

- [ ] 審查兩個 PR：chihyuan-web V0.33.26（`PriceDeskReader` 與商品頁按鈕）、本 repo V1.10.0。
- [ ] 使用者同意後依序：合併並部署 CY Web → 合併並部署價格觀測室（套用 migration `0008`，會刪除空的 `my_price_changes` 表）。
- [ ] 部署後驗收：CY Web 商品頁按鈕（有權限、沒權限變灰）、`?cyweb=` 已追蹤開明細／未追蹤開新增並帶入、未登入登入後回原網址；在 CY Web 改網路價後價格觀測室列表與明細更新、調價紀錄出現；同一品號不能追蹤兩件；手機寬度。
- 第二階段（通知）：V1.11.0，見下。

### V1.9.0 待改清單剩餘項目（2026-12-13）

- [ ] 合併、部署（含 migration `0007`）；部署後用管理員帳號在正式站走一遍（電腦與手機寬度），測試資料從垃圾桶永久刪除。
- [ ] 第 11 項：飛比轉址網址是否穩定沒能驗證（開發環境連不到飛比）；「資料庫」頁的整理連結由管理員決定何時按。
- [ ] 測試商品仍照常排程查價；如果不想讓它們佔查價次數，再決定是否停掉。

### V1.8.0 待改清單修正（2026-12-13）

- [ ] 審查 PR、合併；從 `main` 部署（不需要 migration）。垃圾桶只給管理員須先合併另一個 governance PR（PROJECT_RULES §4 例外）。
- [ ] 部署後驗收：用管理員帳號開垃圾桶，永久刪除 12-13 驗收留下的測試商品；新增一件標題沒寫型號的商品看是否進待確認；手機寬度看三個平台。
- 這次先不改：第 5（查價頁型號排序）、10（門市帳號只給 AI 用，不改）、11（保留期限，預防用，要先決定期限）、19（規格價提醒）、23（手動比價顯示）、26（測試模式，先用垃圾桶立即永久刪除）。

### V1.5.0 經 CY Web 登入

- [x] 在 CY Web 登記登入回跳網址並部署 V1.5.0（2026-11-23，由 CY Web 對話完成；使用者 2026-11-27 確認已是單一登入）。
- [ ] 部署後實機驗證（正常登入已可用，其餘未逐項確認）：未登入開網址 → 到 CY Web 登入或確認 → 回到價格觀測室；錯誤的 state／重放交換碼顯示錯誤頁；登出後顯示「已登出」頁且不會自動再登入；`cypd_session` cookie 屬性不變（HttpOnly、Secure、SameSite=Lax、無 Domain）。

### V1.4.0 上線

- [x] 合併、從 `main` 手動部署、刪除該次部署 run 的 log（2026-11-17）。
- [ ] 實機驗證：查價「全部」三來源合併、設定規格、加入追蹤、三平台售價與調整（含留空停止比價）、手動比價、走勢圖、待確認頁、立即查價與排程一輪。

### 下一版（使用者 2026-11-17 定案方向）

- [x] **從 CY Web 匯入追蹤商品**、**我的售價改以 CY Web 為準**：V1.10.0 實作（調價紀錄只在 CY Web，使用者 2026-12-13）。
- 取代原規劃的 CSV／Excel 批次匯入（不做）。

### 之後

- [x] 價格異動提醒：V1.11.0 接上 CY Web 鈴鐺，門檻先用列表的 5%；資料累積後再看要不要調。
- [ ] 部署流程改為與 CYAccountingWeb 一致（使用者 2026-11-16）：改用 `apps/CYAccountingWeb/scripts/resolve-cyid-production-runtime.mjs` 從正式 CYID 讀取並核對 service、Workspace ID，部署環境只保留本 App 自己的值；配合全站 CYID 部署命名統一一起處理。
- [x] **部署 log 識別值**（使用者 2026-11-16 選方案 2；governance 2.3.62 實作）：CYPriceDesk、CYAccountingWeb 部署已改為由公開主機名稱經 Cloudflare API 解析並先 `::add-mask::`（共用 `.github/scripts/resolve-deploy-runtime.mjs`），CYID D1 ID 改為 secret。CY Web 已於 chihyuan-web 完成。
  - [x] 2026-11-18 合併（#628）後首次 CYPriceDesk 部署：完整 log 不含 Worker／D1／Identity service／Application／Workspace／fetcher 網址／workers.dev 子網域。**自此停止「每次部署後刪除 run log」**。
  - [x] 同日首次 CYAccountingWeb 部署：log 乾淨（只出現 CI 假值）。
  - [ ] CYID（development／production）首次部署時同樣檢查（需先建立 secret，見下）。
  - [ ] 使用者可刪除 GitHub variables（CYPriceDesk Environment `cypricedesk-production`）：`CF_IDENTITY_SERVICE`、`CF_WORKER_NAME`、`CF_D1_DATABASE_NAME`、`CF_D1_DATABASE_ID`、`CF_CYID_APPLICATION_ID`、`CF_CYID_WORKSPACE_ID`、`CF_CYWEB_PORTAL_URL`、`CF_CYPD_FETCHER_URL`、`CF_CYPRICEDESK_CUSTOM_DOMAIN`。
  - [ ] CYAccountingWeb（Environment `development`）可刪除：`CF_WORKER_NAME`、`CF_D1_DATABASE_NAME`、`CF_D1_DATABASE_ID`、`CF_R2_BACKUP_BUCKET`、`CF_CYACCOUNTINGWEB_CUSTOM_DOMAIN`；`CF_BACKUP_TOPOLOGY` 是模式開關（`legacy_gcs`／`parallel_dual_provider`），不是識別碼，保留。
  - [x] CYID：開發版 CYID 已不存在（2026-11-18 確認），開發版部署已移除，`CYID_D1_DATABASE_ID`（secret 與 variable）都不再使用（governance 2.3.63）。
- [ ] `group_summaries` 自 V1.4.0 起前端不再使用（走勢圖改由 `price_observations` 計算），仍照常寫入；確認不需要後可移除。

### 待使用者手動處理

- [x] 刪除 Vercel 舊原型專案與 sandbox 兩個原型分支（使用者 2026-11-18 完成）。

## 已知限制

- 飛比為商品級第三方參考價，來源價格更新時間未確認；蝦皮多規格商品無法確認逐規格售價。
- 「最近查價」取自查價快取，只涵蓋最近一天。
- 無角色差異（有使用權者皆可寫入）、無 Backup／Restore、無資料匯出。
- 金額固定為新臺幣；優惠券、會員價記在備註，不自動扣抵。
