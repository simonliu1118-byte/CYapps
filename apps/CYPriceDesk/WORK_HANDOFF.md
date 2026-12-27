# CYPriceDesk 接手入口

目前狀態以 `TODO.md` 與 GitHub `main`／PR／Actions 為準；本文件只協助新對話接手，不新增永久規則或平行進度表。

## 從哪裡開始

1. 依序讀根 `REPOSITORY_RULES.md`、`REPO_POLICY.md`（含 §4.1 CYID Consumer Governance）、本目錄 `PROJECT_RULES.md`，並比對 AITeam `main` 共通規則版本。
2. 讀 `README.md`（架構、API、部署）、`TODO.md`、`CHANGELOG.md` 與 `docs/work-orders/`（整體路線與各版工作單）。
3. CYID 整合以 `apps/CYCloudIdentity/docs/CONSUMER_INTEGRATION_STANDARD.md` 為準；`src/identity.js` 由 `apps/CYAccountingWeb/src/identity-adapter.js` 移植，兩者的 provider 回應驗證與 first-login fail closed 應維持一致。
4. 在 `apps/CYPriceDesk/` 執行 `npm install`、`npm test`、`npm run build`。

## 目前交接（2026-11-17）

- 本專案自 2026-11-17 起由獨立對話負責；目前進度與待辦只看 `TODO.md`。
- 正式部署：網域 `price.chihyuancm.com`、GitHub Environment `cypricedesk-production`、Vercel 抓價服務（Root Directory `apps/CYPriceDesk/fetcher`）。Worker／D1／Vercel 專案的實際名稱依 `REPO_POLICY` 不寫入本公開 repo，見 Private `CYapps_pvt` 的 `docs/ops/CY_CLOUD_RESOURCES.md`；部署時由網域向 Cloudflare 查得。
- 部署 workflow `.github/workflows/cypricedesk-deploy.yml` 只能從 `main` 手動觸發；部署識別碼由 workflow 在部署時從 Cloudflare 解析並先遮蔽，GitHub 只保留 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`CYPD_FETCHER_SECRET`（V1.18.0 起 Worker 另有自動產生的 `CYPD_VAULT_KEY`，不經 GitHub）。2026-11-18 首次部署 log 已驗證乾淨，不再需要部署後刪除 run log。
- 版本 Major 只由使用者決定；commit 身分 `simonliu1118-byte`（noreply email）；PR 以 squash 合併。
- 介面主色 petrol `#0F5E73`；平台色 蝦皮 `#EE4D2D`、momo `#B5179E`、酷澎 `#346AFF`（使用者 2026-11-17）。

## 架構重點

- Cloudflare Worker（`src/`）＋Workers Static Assets（`public/`）＋D1（`DB`）＋CYID private Service Binding（`IDENTITY`）。前端為原生 HTML／CSS／JS。
- `public/compare.js` 是三平台比價、注意度排序、手動比價計入規則與走勢圖資料整理的唯一實作，瀏覽器與 Worker 共用；`public/core.js` 只剩金額／時間格式與連結驗證。
- 業務資料全站一份；所有寫入與其 audit 在同一個 `DB.batch()`；同時編輯以 `revision` 檢查（409）。
- 部署用的 Worker／D1／Identity service／Application／Workspace ID／入口與 fetcher 網址在部署時由 `.github/scripts/resolve-deploy-runtime.mjs` 依公開主機名稱從 Cloudflare 解析並先 `::add-mask::`，不放 GitHub variables；source 只放 placeholder。要改 binding 須先在 Cloudflare 改。合併 `main` 不部署，只有 `workflow_dispatch` 從 `main` 才部署。

- 自動查價（V1.2.0）：`fetcher/`（Vercel Python，只接受 HMAC 簽章請求）→ Worker `src/search.js`（D1 快取 10 分鐘、同上游間隔 15 秒、blocked 冷卻 30 分鐘）→ `public/search.js`。簽章格式 Worker（`src/fetcher-client.js`）與 fetcher（`fetcher/app.py`）必須一致，兩邊測試共用同一組向量。解析邏輯（`fetcher/momo.py`、`fetcher/feebee.py`、`public/catalog-core.js`）由 sandbox 原樣搬移，改動前先看對應測試。
- 追蹤商品（V1.3.0）：`src/grouping.js`（純函式分組，改規則先看 `tests/tracking.test.js`）、`src/tracking-run.js`（單次查價＋`runScheduled`）、`src/tracking.js`（API）、`public/tracked.js`（V1.4.0 起另有 `chart.js`、`candidates.js`、`pending.js`、`src/manual.js`）。排程與手動查價共用 `runTracked`，查詢走 `src/search.js` 的 `querySource`，不另寫快取或節流。`next_run_at`／`last_run_at` 為 epoch 毫秒，其餘新表時間為 ISO 文字。
- 介面採 CY Web 風格，樣式集中在 `public/styles.css`（token 在檔頭，主色 `#0F5E73`）；新頁面沿用 `.panel`、`.data-table`、`.btn`、`.dialog-surface`，不要另建第二套。
- 測試與 CI 不得連線 momo、飛比或任何外部網站；Worker 測試以 `tests/support/fake-fetcher.js` 取代 `globalThis.fetch`。

## 驗證界線

- 登入：V1.5.0 起只經 CY Web（`src/sso.js`、`src/identity.js` 的 `redeemSsoHandoff`），沒有自己的登入頁。部署前須先在 CY Web 登記回跳網址 `https://price.chihyuancm.com/auth/sso/callback`。本機瀏覽器測試的 `tests/support/local-server.mjs` 內建假入口 `/__portal/sso`。
- 假 fetcher、假 IDENTITY＋node:sqlite 替身的測試、`wrangler deploy --dry-run` 與本機 Playwright 不能替代部署後的實機驗證（真實 CYID、真實 D1、自訂網域）。未實際執行前保持待驗收，不把推測寫成成功。
- 舊 ChatGPT Sites 站與其 localStorage 資料不在本專案處理；搬遷方式見 `README.md`。

## V1.19.0 兩張圖並排

- 並排圖與小圖只在 `public/candidates.js`（`photoPair`、`shopImage`）；賣場圖用 `no-referrer` 直接讀對方網址，不經 Worker、不存。
- 「看圖算進來的」沒有自己的狀態：查詢條件是「有把握的同一件、已計入、標題圖片照片都沒變、還沒有人工判斷」（`src/pending.js` 的 `FROM_MATCHED`）。按「正確」就是存一筆和目前分組相同的人工判斷。

## V1.18.0 交給 GPT 看圖

- 流程只在 `src/match-jobs.js` 的 `runMatchTick`：重新分組 → 收答案 → 送出 → 凌晨清舊批次。只在 5、15、25…分那幾次排程跑，和查價不搶同一次的額度。
- `tracked_products.photo_match` 記「上次重新分組時用的照片編號」，空白＝照文字規則。和 `cyweb_photo_id` 或開關不一致的商品才會重新分組。
- 批次先寫進 `match_jobs`（`sending`）才送；送到一半斷線，下一輪用標題裡的批號找回。收答案時以送出當時的快照比對，標題、圖或照片變了就不採用。
- 授權：`service_credentials` 的 `offhand` 是使用中的，`offhand-pending` 是等管理員允許的；換新時以 `lock_until` 擋住同時換新（舊的 refresh token 用過就失效）。任何回應、audit、log 都不得出現授權內容。
- `dot` 和 `chatgpt` 在 Offhand 是兩個不同的 GPT，名稱是設定值，不要寫死。
- 測試用 `tests/support/fake-offhand.js`，不連外。

## V1.17.0 看圖判斷的資料和規則

- 一筆賣場落在哪一組只由 `src/photo-match.js` 的 `groupCandidate` 決定（查價、改規格後重新分組、取消判斷三處共用）；`grouping.js` 仍是文字規則和人工判斷。尺寸解析只在 `src/specs.js`。
- 開關是 `app_settings.photo_matching`，沒有這一列就是關。沒有商品照的商品連這一列都不讀。
- 誤差兩段：只看文字時 9% 內當成一樣（3 吋和 7.5 公分、7 公分都不刪），看圖說是同一件後收緊到 3%，超過就請人看。
- 看圖結果不能用時的分組是 `waiting`：不在待確認件數裡，也不計入比價。
- 設計文件原本列的「賣場」表沒有做：`latest_candidates` 已經有同樣的資料。工作與憑證的表在 V1.18.0。

## V1.16.0 商品照

- 照片只在 CY Web 換；這裡只記封面照編號 `tracked_products.cyweb_photo_id`（空白＝沒有），和售價走同一條快取路徑（`src/cyweb.js` 的 `cacheFrom`、`cacheStatement`、`sameCache`），不得另寫一條更新。
- 小圖每次經 `CYWEB.getPhotoThumb(品號, 照片編號)` 讀，不存進 D1。CY Web 只回目前的封面照，換過照片的舊編號讀不到。
- 換照片編號一定會變：看圖判斷要記下判斷當時的編號，不同就重看。給 GPT 看的短期網址在 `src/match-photo.js`（V1.18.0）。
- 測試用 `createFakeCyweb()` 的 `set(品號, {photoId})` 與 `photos`。

## V1.15.0 拿掉 Grok

- Grok 的 API、webhook、判讀與建檔補完都已刪除；`grok_*` 三張表只剩永久刪除商品時會清，下一版刪表。`audit.js`、`app.js` 裡的 `grok.*` 文字是給舊操作紀錄看的，要留著。
- 候選的人工操作在 `public/candidates.js`（判斷、刪除、清除全部待確認、頁面價），伺服器端在 `src/tracking.js`；測試在 `tests/candidates.test.js`。

## V1.14.0 查價來源

- 賣場識別只在 `public/catalog-core.js` 的 `toListings`（瀏覽器與 Worker 共用）；不得再拿飛比連結當識別碼。
- 識別碼換了怎麼接回人工資料只在 `src/listing-carry.js`；搜尋字只在 `src/keywords.js`；一次查價怎麼合併新舊清單、何時再查只在 `src/tracking-run.js` 的 `merge`、`nextCheck`。
- `parsed_json` 的 `wide`、`maybeOwn`、`recheck` 是查價時得知的事，`grouping.js` 的 `groupListing` 依它們放待確認；重新分組時要用 `flagsOf` 帶著走。
- `source_state_json`：每平台 `miss`（連續幾天沒找到）、`foundAt`、`words`（用過的放寬字），以及 `retry`（只補查哪個來源）。

## V1.13.0 頁面核對價

- `page_price_checks`（`src/page-checks.js`）：人在商品頁看到的現價；套用只在 `public/compare.js` 的 `withPageChecks`（30 天內取代查價價格、`available=0` 不計入），`tracking.js` 的 `list()` 與 `detail()` 都先套用再算同規格與換算。候選的 `price` 仍是查價結果，`pageCheck` 另外帶頁面價與是否計入。

## V1.12.0 自家賣場與換算

- 換算只在 `public/compare.js`（`conversionOf`、`conversionLabel`、`convertedPrices`，`comparePlatform` 的 `converted`）；伺服器與畫面都用它，不得另寫一份。同規格不到 `MIN_SAME`（3）筆才用換算價。
- 自家賣場：`own_stores` 表與 `src/own-stores.js`（`/api/own-stores`）；逐筆標記是 `listing_judgments.verdict = 'own'`，`grouping.js` 分到 `own` 群組，查價與重新分組都直接刪掉那筆候選，不寫進 `latest_candidates`。
- 盒數、每盒片數存在 `listing_judgments.box_count`、`content_quantity`（可空）。

## V1.11.0 CY Web 通知

- 差距一律比同規格中位數（`public/compare.js` 的 `gapOf(mine, median)`），不是最低價（使用者 2026-12-13）。
- `src/cyweb-alerts.js`：排程查價後把要看的品號整份送給 `CYWEB_NOTIFY.replaceAlerts`；不得送任何價格（只送品號與雜湊）。CY Web 讀不到時不送。
- 測試以 `tests/support/env.js` 的 `createFakeNotifier()` 代替 CY Web（`sent`、`down`）。CY Web 端在 chihyuan-web `worker/item/item-price-desk-alerts.ts`。

## V1.10.0 CY Web 連動

- 售價唯一來源是 CY Web（`src/cyweb.js`）：`CYWEB` binding 的 `getItemByNo`／`getItemsByNos`／`getPriceChanges`，平台以 CY Web id 對應，不用名稱。`my_price_*` 只是快取；讀不到 CY Web 時不得讓頁面失敗。
- 測試以 `tests/support/env.js` 的 `createFakeCyweb()` 代替 CY Web（`set()`、`changes`、`down`）。真實 RPC 只能在兩邊都部署後實機驗證。
- CY Web 端的接口與欄位在 chihyuan-web `worker/item/item-price-desk-reader.ts`；不得加成本、毛利、批發價等欄位。

## V1.7.0 審查交接

測試環境以 390 px 手機及桌面核對：搜尋品號、待確認摘要、點選待確認數切換複審、採用後續筆、派工及停止、手機查價卡片。雙分頁調價時須顯示最新售價再確認；查價失敗沿用歷史資料時以來源成功時間核對。正式環境由審查後另行決定發布。
