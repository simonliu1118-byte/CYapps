# CYPriceDesk 變更紀錄

> 本文件只記錄歷史，不是規則來源。版本來源為 `VERSION` 與 `BUILD`。

## V1.11.0（Build 0）— 2026-12-14

CY Web 連動第二階段：通知（規劃文件「CYWEB 商品連動價格觀測室查價規劃」，使用者 2026-12-13「第二階段開工」）。需配合 CY Web V0.33.28（chihyuan-web），**先部署 CY Web 再部署本版**；不需要 migration。

- 每 10 分鐘排程查價之後，把「現在要看的商品」整份送給 CY Web 的鈴鐺：新的 private Service Binding `CYWEB_NOTIFY`（CY Web 具名入口 `PriceDeskNotifier.replaceAlerts`，RPC，沒有公開網址），不在清單裡的就從鈴鐺消失。
- 什麼時候要看：連動 CY Web 品號、不是測試商品、CY Web 讀得到的商品，任一個有比價的平台我的售價比市場同規格最低價高 5% 以上（和列表的紅色差距同一條線）。待確認、查價失敗不通知。
- 只送品號和一段雜湊（哪幾個平台、市場最低價多少算出來的，看不出價格）；CY Web 不存任何價格。市場最低價變了，雜湊就變，看過的人會再收到一次。
- CY Web 讀不到時這一輪不送，免得用不完整的清單把鈴鐺清空；送失敗也不影響查價。
- 測試：新增 `tests/cyweb-alerts.test.js`；`tests/support/env.js` 加上 `createFakeNotifier()`。

## V1.10.3（Build 0）— 2026-12-14

- **不比價的平台不去查價**（使用者 2026-12-14「全部照做」）：連到 CY Web 品號的商品，查價前先讀 CY Web 網路價；留空或填 0 的平台不查（momo 不查 momo；蝦皮、酷澎都不比價就不查飛比），該來源狀態記為「不比價，未查」，不算失敗、不影響下次排程。
- 不比價平台原本留在待確認的候選，下次查價（排程或立即查價）時移除，之後也不會再進來。
- 沒有 CY Web 品號的商品照舊三個平台都查。不需要 migration，與 CY Web V0.33.27 互不相依。
- 測試：`tests/tracking.test.js` 新增；`tests/trash.test.js` 的測試商品補上 momo 售價（它驗證 momo 候選）。

## V1.10.2（Build 0）— 2026-12-13

- CY Web 網路價**留空或填 0 意思一樣：這個平台不比價**（使用者 2026-12-13：「不管是免費、忘了填其實結果都是不比價」）。從 CY Web 讀到 0 一律當成沒有售價：商品卡顯示「不比價」與「CY Web 網路價留空或填 0，不與此平台比價。」，不算差距、不進查價快照與走勢圖的售價線；售價調整紀錄裡留空與 0 也都寫「不比價」，留空改成 0（或反過來）不列為調價。不另做「不販售」勾選。只改價格觀測室；CY Web 不動。

## V1.10.1（Build 0）— 2026-12-13

V1.9.0 正式站走查找到的三個小問題（使用者 2026-12-13 要三個一起修），加上選單合併與右上角使用者照 CY Web。不需要 migration。

- 走勢圖：商品頁開著時新增第一筆手動比價（或某平台第一次有線），新出現的線預設打開，不必重新整理；使用者自己關掉的線重畫後維持關著。
- 手機：追蹤商品卡片的「更多」選單打開時浮在卡片上，不再把頁面撐寬左右捲動。
- 手機：垃圾桶改成一筆一張卡片（商品、刪除者、刪除時間、剩下、救回／立即永久刪除），不再左右捲動。
- 選單（使用者 2026-12-13）：「操作紀錄」和「資料庫」合併成「系統」，裡面分「操作紀錄」「資料庫」兩個頁籤；資料庫頁籤和原本一樣只給管理員。頁籤照 CY Web 的頁籤做法（底線式、`role="tab"` 按鈕）。網址 `#audit`、`#database` 不變。
- 右上角使用者（使用者 2026-12-13）：照 CY Web 的個人按鈕，頭像下的名字下面顯示權限（超級管理員、管理員、一般使用者），超級管理員金色、管理員銅色；手機只顯示頭像。
- 測試：`npm test` 補回 V1.10.0 合併時漏掉的 `tests/remaining-items.test.js`，新增 `tests/walkthrough-fixes.test.js`。

## V1.10.0（Build 0）— 2026-12-13

CY Web 連動第一階段（規劃文件「CYWEB 商品連動價格觀測室查價規劃」，使用者 2026-12-13 決定）。需配合 CY Web V0.33.26（chihyuan-web），**先部署 CY Web 再部署本版**。

- 我的售價改從 CY Web 讀：依 CY Web 品號經 Service Binding `CYWEB`（CY Web 具名入口 `PriceDeskReader`，唯讀 RPC）讀商品與蝦皮／momo／酷澎網路售價（平台以 CY Web id 1／2／3 對應）。列表與明細每次開啟都讀最新售價；讀不到 CY Web 時顯示上次讀到的售價與時間，頁面照常可用。CY Web 已停用或找不到品號時另外標示。
- 移除價格觀測室的「調整售價」與自己的售價紀錄（`my_price_changes`，正式資料 2026-12-13 查為 0 筆）。售價調整紀錄改讀 CY Web；走勢圖「我的售價」線用 CY Web 調價紀錄，讀不到時用每次查價留下的售價快照（`tracked_runs.my_prices_json`）。
- 新增與編輯：「從 CY Web 帶入」名稱、型號（CY Web 規格）、包裝單位，包裝數量由人確認；品號不存在回「CY Web 找不到這個品號」，讀不到 CY Web 時請稍後再試。一個 CY Web 品號只對應一件追蹤商品（垃圾桶裡的不算），新增、修改、救回遇到已占用的品號都會擋下。
- CY Web 商品頁的「價格觀測室」按鈕開 `/?cyweb=<品號>`：已追蹤就開該商品明細，沒有就開新增視窗並帶入；未登入時登入後回到同一個網址。
- D1 migration `0008_cyweb_link.sql`：`tracked_products` 加 `cyweb_status`、`cyweb_synced_at` 與 CY Web 品號唯一索引，`tracked_runs` 加 `my_prices_json`，刪除 `my_price_changes`。（`0007` 留給同時進行的待改清單版本。）
- 部署：設定加 `CYWEB` binding；`.github/scripts/resolve-deploy-runtime.mjs` 以 `CYWEB_PORTAL_URL` 的主機名稱查 custom domain 得到 CY Web Worker 名稱並先遮蔽，不放進 repo。

## V1.9.0（Build 0）— 2026-12-13

依 1.7.0 驗收待改清單剩下的第 5、11、17、19、23、26 項（使用者 2026-12-13 照建議）。需要 migration `0007_retention_and_test_products.sql`。

- 第 5 項：查價頁標題有搜尋型號的排前面，沒有的收進可展開的「其他結果」。
- 第 11 項：保留期限（使用者 2026-12-13）：商品還在（含垃圾桶）的操作紀錄永久保留，商品永久刪除後保留 5 年；和商品無關的操作紀錄永久保留；超過 365 天的歷史價格每天只留一筆摘要。每日 03:00–05:00 自動整理並記操作紀錄。新增管理員「資料庫」頁：大小（超過 1 GB 提醒）、各表筆數、可改兩個期限、把舊的飛比轉址連結整理成商品編號（先顯示筆數再確認）。新的蝦皮、酷澎查價直接用商品編號。
- 第 17 項：編輯追蹤商品也能用 Grok 補完；補完只填空白欄位，已有值的顯示建議，按「套用」才換。編輯的補完綁定這件商品、只能用一次。
- 第 19 項：同規格價格比中位數低 30% 以上的標「可能是規格價」，不計入最低價和走勢圖；可按「確認價格是真的」計入（價格變了要再確認），也可取消。
- 第 23 項：最低價來自手動比價時，價格旁標「手動 MM-DD」，清單的最後成功顯示手動日期；走勢圖把手動比價畫在該平台下，菱形標記，可單獨開關。
- 第 26 項：管理員可把商品標成測試商品：只在「測試商品」篩選出現、不進待確認；垃圾桶標「測試」，可一次永久刪除全部測試商品。

## V1.8.0（Build 0）— 2026-12-13

依 1.7.0 驗收待改清單（2026-12-13）修正。

- 垃圾桶（使用者 2026-12-13 決定）：刪除追蹤商品先進垃圾桶，30 天後由排程連同查價紀錄、候選、歷史價格、判斷、手動比價、售價紀錄、Grok 任務永久刪除；操作紀錄、共用的規格設定（`listing_classifications`）與查價快取不刪。只有 CYID Workspace Role 為 ADMIN／SUPER_ADMIN 的管理員看得到垃圾桶，可救回（恢復為只手動查價，已有相同商品時先提醒）或立即永久刪除。到期清除以固定系統身分記操作紀錄。不需要 migration。
- 歸類：標題沒寫型號的結果改為待確認，不再判成不相關；包裝數量（200PCS）不當成型號；型號可以留空（全部待確認）；片、PCS、PC 與入視為同一單位。修改商品後立刻用本輪候選重新歸類。
- 查價結果與定期查價去掉重複的列（同連結，或同標題、價格、賣家）。從查價「加入追蹤」時，查詢關鍵字換成這一列的型號。
- Grok：沒選候選時只送這一輪還沒判讀過的，筆數也只算這些；按鈕不能按時寫出原因；修正審核面板按鈕有時一直是灰的。
- 畫面：待確認頁「最早查價」改為「本輪查價」；平台沒有價格時寫「尚未採用」或「查價失敗」；手機卡片三個平台都顯示；清單載入中顯示「載入中…」；停用的上一頁、下一頁改淡色；關掉定期查價標成「只手動查價」並改提示；新增後提示可「前往商品」；刪除按鈕加字、選單可按 Esc 或點外面關閉；刪除候選的視窗說明只刪這一輪；不相關候選的選單改名「改判」。
- 操作紀錄：刪除候選記商品名和候選標題（舊紀錄只顯示連結開頭）；複審 Grok 判讀記商品名；新增救回與永久刪除兩種紀錄。

## V1.7.0（Build 0）— 2026-11-30

- 追蹤清單：每頁 20 件分頁，可依品號、品名、型號或規格搜尋；新增「查價異常」篩選，各平台顯示最後成功查價時間。手機只顯示差距最大的平台，另有「三平台」連結。
- 待確認頁改為依商品列出摘要（筆數、最早查價），點選後在追蹤商品頁開啟複審側欄（桌面在右側、手機單欄），逐筆判斷、採用後自動看下一筆。
- 商品詳情加入區段跳轉（比價、待確認、走勢、紀錄）。手機查價結果改為卡片。
- 修正：新增追蹤商品重送不重複建立（`requestId`）；調價遇他人已修改時顯示最新售價再確認；人工判斷只套用到同一輪候選（`runId`，換輪回 409）；從查價加入追蹤時帶入規格屬性。

## V1.6.1（Build 0）

- 追蹤清單新增項次、獨立規格欄及刪除圖示。刪除會停止查價和 Grok 判讀，保存歷史。
- 待確認頁新增「清除全部待確認」與獨立的 Grok 批次管理。候選列優先顯示搜尋價、Grok 判讀及複審動作。
- 同一商品一次保留一個待處理判讀。派工顯示領取與回填進度、逾時、重送及停止。Grok 問題改為直接選擇或自填的卡片。

## V1.6.0 Build 1 — 2026-11-28

- 派工失敗時顯示原因：「派工未確認（HTTP 401），請重送」或「派工未確認（連線失敗：…），請重送」，用來分辨 webhook 網址、金鑰或網路問題（首次實機派工失敗、Grok 未收到請求）。webhook 遇轉址不再直接視為連線錯誤，改記錄 HTTP 狀態碼。

## V1.6.0（Build 0）— 2026-11-28

- Grok 依商品條件補完新增追蹤欄位，附欄位依據和關鍵字試搜結果。草稿可再開啟、回答提問或捨棄。
- momo 與飛比酷澎候選可派工判讀規格及選項價格。人工可同意、修正採用或要求再查。同規格價格在複審後更新當輪觀測。
- 商品詳情及待確認頁可刪除當輪候選，並同步更新待確認筆數。
- 新增 D1 migration `0005_grok.sql`、Grok webhook 及機器接口。部署設定見 README，操作約定見 [Grok routine 說明](docs/GROK_ROUTINE.md)。

## V1.5.0（Build 0）— 2026-11-23

升 Minor：改為經 CY Web 登入（使用者 2026-11-23：不保留備用，直接切換並拿掉舊的）。依據 `apps/CYCloudIdentity/docs/SSO_PORTAL_DESIGN.md` §6、`CONSUMER_INTEGRATION_STANDARD.md` §21.3。

- 未登入的頁面請求產生 `state`（cookie `__Host-cypd_sso_state`，10 分鐘）後 303 到 CY Web；`/auth/sso/callback` 驗證 `state`、以 IDENTITY binding 兌換交換碼、設定與舊登入完全相同屬性的 `cypd_session` cookie，並回到原本要去的同源路徑。`/auth/*` 回應一律 `no-store`、`no-referrer`。
- 移除：獨立登入頁（`public/login.html`、`/login`）、`POST /api/auth/login`、`GET /api/auth/portal`、`loginWithCyid`、密碼長度檢查、員工編號／密碼表單、記住我與忘記密碼。首次登入與密碼相關畫面由 CY Web 負責。
- 登出只登出本 App，之後顯示「已登出」頁與「重新登入」按鈕（不自動導向，避免迴圈）。
- `CYID_CONSUMER_VERSION` 1.0.6 → 1.2.0。
- **部署前置**：先在 CY Web「系統登記」→ 設定，為價格觀測室登記登入回跳網址 `https://price.chihyuancm.com/auth/sso/callback`，再部署本版；未登記時使用者無法登入。

## V1.4.0（Build 0）— 2026-11-17

升 Minor：介面改版與三平台比價。依據 `docs/work-orders/WO-1.4.0.md`。

- 導覽只留「查價」「追蹤商品」「待確認」（含筆數徽章）「操作紀錄」；預設首頁為「查價」。移除比價總覽、自動查價分頁、手動價格紀錄（新增查價、CSV 匯入匯出、`/api/records*`）。
- 查價：關鍵字＋來源下拉（全部／momo／蝦皮／酷澎），結果合併成一張可排序、可依來源篩選的表；每列可設定規格、不使用、加入追蹤；無查詢時顯示最近查價（`GET /api/search/recent`）。
- 追蹤商品：我的售價分蝦皮／momo／酷澎三格（空白不比價）與各自連結；共用關鍵字＋個別來源覆寫；新增選填「CY Web 品號」；每平台獨立比價（差距 5% 以上警示）；預設依「最需要注意」排序；可手動新增比價（30 天內計入）。
- 商品詳情：三張平台卡、單張多線走勢圖（原生 SVG，可切換各線、3 個月／1 年／全部、浮動數值框）、候選商品分頁籤、手動比價表、售價調整紀錄。
- 待確認頁（`GET /api/pending`）：所有追蹤商品的待確認候選依商品分組，直接判斷。
- 比價規則與走勢圖資料整理集中於 `public/compare.js`（Worker 與瀏覽器共用）；`public/core.js` 只留 Worker 與介面仍使用的部分。
- 審查修正：手機查價表賣家併入商品欄，價格欄不需捲動即可看到；表格內操作按鈕不換行。調整售價可留空，表示該平台停止比價（記入調價紀錄，走勢圖該段中斷）。
- `migrations/0004_redesign.sql`：重建 `tracked_products`、`my_price_changes`（加 `platform`），新增 `manual_comparisons`，移除 `price_records`。正式庫無業務資料，不搬移舊資料。

## V1.3.2 — 2026-11-17

- 抓價服務（Vercel）入口改為根目錄 `fetcher/app.py`（Vercel Flask 預設入口），移除轉址規則；原轉址會讓 Flask 收到改寫後的路徑，`/v1/momo`、`/v1/feebee` 一律 404。

## V1.3.1 — 2026-11-16

- 登入頁改為與 CY Web 登入卡片相同的版面與數值（標題、必填標示、記住我、忘記密碼？連到 CY Web），主色維持石油藍。
- 網站圖示與側欄品牌改用 CY Icon Family 的 PRC 圖示（AITeam #86）。

## V1.3.0（Build 0）

升 Minor：新增追蹤商品與定期查價。依據 `docs/work-orders/WO-1.3.0.md`。

- 新增「追蹤商品」：自動分組（同規格／其他包裝／待確認／無關）、人工判斷（依追蹤商品＋來源＋商品識別保存，標題變了回到待確認）、自己的售價與修改紀錄、立即查價。
- Worker Cron `*/10`：臺北 08:00–22:00、每次最多 1 個到期商品、查完隨機 7–14 天後再查；`/api/search` 與排程共用 `querySource`（快取、間隔、冷卻）。
- `migrations/0003_tracked_products.sql`（儲存方案 B）；`wrangler.template.jsonc` 加 `triggers.crons`。
- 整站介面改為 CY Web 簡潔商務風格（主色靛藍 `#3B4CCA`，使用者指定），移除行銷式文字與裝飾。

## V1.2.0（Build 0）

升 Minor：新增自動查價能力。依據 `docs/work-orders/WO-1.2.0.md`。

- 新增 `fetcher/`（Vercel Python）：momo（never-primp）與飛比抓價，解析邏輯自 sandbox ScraplingProbe 原樣搬移；只接受 HMAC-SHA256 簽章請求。
- Worker 新增 `GET /api/search`（D1 快取 10 分鐘、同上游 15 秒間隔、blocked 後冷卻 30 分鐘、飛比蝦皮／酷澎共用一次抓取）與 `/api/classifications`（人工分類，D1、全站共用、依來源隔離、寫 audit）。
- 新增「自動查價」頁（momo、飛比蝦皮、飛比酷澎分開查詢）、規格解析與單位價統計、查到的結果一鍵加入價格紀錄。
- `migrations/0002_auto_query.sql`；`wrangler.template.jsonc` 加 `CYPD_FETCHER_URL`；`CYPD_FETCHER_SECRET` 為 Worker secret。
- CI 加 Python 3.12 fetcher 測試；部署 workflow 於 deploy 後寫入 `CYPD_FETCHER_SECRET`。

## V1.1.0（Build 0）

升 Minor：儲存與登入方式改變，使用者明顯感受。依據 `docs/work-orders/WO-1.1.0.md`。

- 手動查價原型從瀏覽器 localStorage（ChatGPT Sites）搬到 Cloudflare Worker＋Workers Static Assets＋D1，以 CYID 登入（`CYID_CONSUMER_VERSION` 1.0.6）。
- 價格紀錄全站一份；有 Application Access 者皆可查看、新增、修改、刪除、匯入、匯出；以 `revision` 處理同時編輯（409）。
- 新增、修改、刪除、匯入皆寫 append-only 操作紀錄（操作者取自 CYID principal），畫面新增「操作紀錄」。
- 側欄與頂部改為顯示登入者姓名與「登出」；新增獨立登入頁 `/login`。
- 比較、CSV、範例模式等原有語意不變；`public/core.js` 仍是驗證／比較／CSV 的唯一實作，Worker 端匯入同一份。
- 新增 `migrations/0001_initial.sql`、`wrangler.template.jsonc`、`scripts/render-wrangler.mjs`；移除 `deploy/hosting.template.json`。
- CI：`cypricedesk-check.yml` 改為 npm ci／測試／語法／建置／scan／wrangler dry-run；新增只能手動觸發的 `cypricedesk-deploy.yml`。

## V1.0.0（Build 0）

初始需求探索原型：瀏覽器 localStorage、ChatGPT Sites 私有部署。
