# CYPriceDesk — 價格觀測室

價格觀測室：查詢 momo、蝦皮、酷澎的市場價格，並追蹤自己的商品——系統每 7～14 天自動查價一次，依同規格比較自己在三個平台的售價與市場最低價，作為調整定價的依據。正式站 https://price.chihyuancm.com/（V1.3.2 起上線；V1.5.0 起經 CY Web 登入）。業務資料全站只有一份，有 CYPriceDesk Application Access 的人都能使用全部功能，每次寫入都留下 append-only 操作紀錄。各版內容見 `CHANGELOG.md`，路線見 `docs/work-orders/README.md`。

- 正式原始碼位置：`simonliu1118-byte/CYapps` 的 `apps/CYPriceDesk/`。
- 版本來源：`VERSION`（`1.5.0`）、`BUILD`（`0`）；`CYID_CONSUMER_VERSION` 為 `1.5.0`。這只是工程識別，不表示已有正式 GitHub Release 或產品驗收。
- 規則依根 `REPOSITORY_RULES.md`、`REPO_POLICY.md` 與 `PROJECT_RULES.md`；本文件只描述現況。

## 架構

```
瀏覽器 ── 原生 HTML／CSS／JS（public/）
   │
Cloudflare Worker（src/index.js）── Workers Static Assets（ASSETS）
   ├─ IDENTITY（private Service Binding）→ CYCloud Identity：SSO 兌換／resolve／logout
   ├─ CYWEB（private Service Binding，具名入口 PriceDeskReader）→ CY Web：依 CY Web 品號讀商品、網路售價與調價紀錄（唯讀 RPC）
   ├─ CYWEB_NOTIFY（private Service Binding，具名入口 PriceDeskNotifier）→ CY Web 鈴鐺：送要看的品號（不含價格）
   ├─ DB（D1）：audit_log、manual_comparisons、search_cache、upstream_state、listing_classifications、tracked_*（見「追蹤商品」）
   ├─ Cron（*/5 * * * *）→ scheduled()：0、10、20…分定期查價（每小時整點那一輪之後通知 CY Web 鈴鐺）、清除垃圾桶到期商品、每日整理（保留期限）；5、15、25…分只做看圖判斷
   ├─ offhandapp.com（HTTPS，管理員核准過才會連）→ 把等看圖的賣場交給 GPT、收回答案
   └─ CYPD_FETCHER_URL（HTTPS，HMAC 簽章）→ fetcher/（Vercel，Python）→ momo、飛比
```

| 檔案 | 責任 |
| --- | --- |
| `src/index.js` | Worker 入口：路由、登入閘門（未登入頁面 303 到 CY Web、`/api/*` 401） |
| `src/sso.js` | 經 CY Web 登入：state／回跳路徑 cookie、`/auth/sso/*`、錯誤與已登出頁 |
| `src/identity.js` | CYID 交換碼兌換／resolve／logout 與 `cypd_session` cookie，由 CYAccountingWeb 的 adapter 移植 |
| `src/identity-ui.js` | `GET／HEAD /_cyid/ui/account-menu/v1.js`：把 CYID 共用帳號選單元件 `<cy-account-menu>` 經 `IDENTITY` 同源轉送（免登入、只轉送 If-None-Match、不帶任何憑證、失敗或逾時 502）；頁面不存副本，右上角選單的外觀全由元件負責，本 App 只綁登出 |
| `src/audit.js` | `auditStmt`（每個寫入與其 audit 在同一個 `DB.batch()`）與 `GET /api/audit` |
| `src/manual.js`、`src/pending.js` | 手動比價 CRUD（revision＋audit）；`GET /api/pending` 待確認清單 |
| `src/search.js`、`src/fetcher-client.js` | `GET /api/search`：D1 快取、間隔、冷卻，再以簽章呼叫 fetcher |
| `src/tracking.js`、`src/tracking-run.js`、`src/grouping.js` | 追蹤商品 API、單次查價與排程、自動分組（純函式） |
| `src/trash.js` | 垃圾桶：管理員列出、救回、立即永久刪除、一次永久刪除全部測試商品；排程清除到期（30 天）商品；永久刪除時標記該商品的操作紀錄 |
| `src/retention.js` | 保留期限與每日整理（操作紀錄、歷史價格摘要）、資料庫管理頁 API（只限管理員） |
| `src/variant.js` | 可能是規格價的人工確認（`price_confirmations`） |
| `src/page-checks.js` | 頁面核對價（`page_price_checks`）：人在商品頁看到的現價，30 天內取代查價結果 |
| `src/photo-match.js`、`src/regroup.js`、`src/specs.js` | 看圖判斷的分組規則、重新分組、尺寸核對 |
| `src/match-jobs.js` | 看圖的工作：送出、收回、逾時、重新分組（每 10 分鐘一輪） |
| `src/match-admin.js`、`src/match-link.js`、`src/offhand.js`、`src/vault.js` | 看圖設定 API（只限管理員）、連接與換新授權、呼叫 Offhand、加密與簽章 |
| `src/match-photo.js` | `GET /match-photo/<簽章>.jpg`：給 GPT 看的商品照，不用登入、3 小時失效 |
| `src/classifications.js` | 人工規格分類 API（D1、全站共用、依來源隔離、寫 audit） |
| `fetcher/` | Python 抓價服務（Vercel）：`app.py`（Vercel Flask 預設入口）、`momo.py`、`feebee.py`、`tests/` |
| `public/tracked.js`、`public/shell.js` | 追蹤商品頁；頁面切換、使用者選單 |
| `public/search.js`、`public/catalog-core.js` | 自動查價頁；規格解析與單價統計（瀏覽器與 Worker 共用） |
| `public/compare.js` | 三平台比價、差距與注意度排序、手動比價計入規則、走勢圖資料整理的唯一實作；瀏覽器與 Worker 共用 |
| `public/core.js` | 金額與臺北時間格式、連結驗證（Worker 與瀏覽器共用） |
| `public/app.js`、`ui.js`、`chart.js`、`candidates.js`、`pending.js` | 使用者與操作紀錄頁、共用小工具、走勢圖（原生 SVG）、候選商品與判斷、待確認頁 |
| `public/trash.js`、`public/database.js`、`public/matching.js` | 垃圾桶、資料庫管理頁、頁內的「看圖判斷」設定（只限管理員） |
| `public/index.html`／`styles.css` | 主畫面（PC／手機共用）、RWD |
| `migrations/` | D1 schema（`0001` 價格紀錄、`0002` 自動查價、`0003` 追蹤商品、`0004` 改版：三平台售價、手動比價、`0005` Grok 試點（V1.15.0 停用）、`0006` 垃圾桶、`0007` 保留期限與測試商品、`0008` CY Web 連動、`0009` 自家賣場與換算、`0010` 頁面核對價、`0011` 降低讀取量、`0012` 固定的賣場識別碼、`0013` 商品照編號、`0014` 看圖判斷結果、`0015` 看圖工作與連線授權） |
| `wrangler.template.jsonc`、`scripts/render-wrangler.mjs` | 只含 `__PLACEHOLDER__` 的設定模板，與部署時由環境變數產生設定的 script |
| `scripts/build.mjs` | 產生可供 public-package scan 的 `dist/` |
| `tests/` | `compare.test.js`（比價與走勢圖資料規則）、`worker.test.js`（Worker＋假 IDENTITY＋node:sqlite D1 替身）、`search.test.js`、`tracking.test.js`、`ui.test.cjs`（Playwright，另備） |

## 登入與授權

- 本 App 沒有自己的登入頁，一律經 CY Web 登入。未登入的頁面請求（`/`）：Worker 產生 32 bytes 隨機 `state`（base64url），存 cookie `__Host-cypd_sso_state`（`HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`，內容為 `state.<回跳路徑 base64url>`），303 到 `<CYWEB_PORTAL_URL>/sso?app=<CYID_APPLICATION_ID>&state=…`。`/api/*` 仍回 401，前端收到 401 就把整個視窗導回 `/`。
- `GET /auth/sso/callback?code&state`：以常數時間比對 query `state` 與 cookie，缺少或不符不兌換；不論結果都清除 state cookie；以 `IDENTITY` binding 的 `POST /v1/identity/sso/handoff/redeem`（`x-identity-application` 為本 App 自己的 ID、body 只有 `{code}`）兌換，成功設定 HttpOnly、Secure、SameSite=Lax、不設 Domain、帶 `Expires` 的 `cypd_session` cookie，303 回原本要去的路徑（只接受同源相對路徑，其他一律 `/`，網址不留 code）；失敗顯示錯誤頁與「重新登入」按鈕。所有 `/auth/*` 回應 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`，不記錄 code、state、token。
- 首次登入、忘記密碼、變更密碼都在 CY Web 處理；首次登入未完成者換不到交換碼。
- 每個受保護請求都以 `POST /v1/identity/session/resolve` 重新驗證；被拒（停用、撤銷 Application Access 等）即清 cookie 並回 401／302。
- 登出：只登出本 App——先呼叫 provider logout，再清 cookie，303 到 `/auth/signed-out`（「已登出」頁，按「重新登入」才重新開始，不自動導向）。瀏覽器看不到 provider token。
- 沒有 app-local 角色限制：通過 resolve（含 Application Access）即可使用全部功能。

## 資料與 API

所有業務資料全站一份、不分使用者；`audit_log` 只新增不修改，每個寫入與其 audit 在同一個 `DB.batch()`。操作者一律取自 CYID principal。金額固定為新臺幣。

| API | 說明 |
| --- | --- |
| `GET /api/me` | 登入者 `{employeeNo, displayName, workspaceRole, isAdmin}`（`isAdmin`＝Workspace Role 為 ADMIN 或 SUPER_ADMIN） |
| `GET /api/audit?limit=` | 最近操作紀錄 |
| `GET /api/search?source=momo｜shopee｜coupang&keyword=&page=` | 查價：D1 快取 10 分鐘、同上游間隔 15 秒、blocked 冷卻 30 分鐘；飛比一次抓取同時供蝦皮與酷澎（查價頁「全部」由前端依序呼叫三個來源並合併成一張表） |
| `GET /api/search/recent` | 最近 10 個不同關鍵字（取自共用 `search_cache`，快取保留 1 天，所以只涵蓋最近一天） |
| `GET／PUT／DELETE /api/classifications` | 人工規格設定（「設定規格」，D1、全站共用、依來源隔離、寫 audit） |
| `GET／POST /api/tracked` | 列表（每平台 `{mine,min,median,count,gap,warn}`、`attention`、待確認筆數）／新增 |
| `GET／PUT /api/tracked/:id` | 詳情（三平台比較、走勢圖資料、候選、手動比價、CY Web 調價紀錄 `priceChanges`，讀不到 CY Web 時為 `null`）／編輯（帶 `revision`，衝突 409；不能改售價；改 CY Web 品號會立刻讀 CY Web） |
| `GET /api/tracked/cyweb/:itemNo` | 從 CY Web 帶入：`{itemNo, status: ok｜not_found｜unavailable, item: {name, spec, unit, active, prices, photoId}, trackedId, trackedName}` |
| `GET /api/tracked/:id/photo?v=<照片編號>` | CY Web 封面照的小圖（JPEG，要登入）；沒有商品照 404，讀不到 CY Web 503。每次向 CY Web 讀，本 App 不存照片 |
| `POST /api/tracked/:id/run` | 立即查價 |
| `GET /api/trash` | 垃圾桶（只限管理員，其他人 403）：`{days: 30, products: [{id, name, model, deletedAt, deletedBy, purgeAt, daysLeft, isTest}]}` |
| `DELETE /api/trash?test=1` | 一次永久刪除垃圾桶裡所有測試商品（只限管理員），回 `{purged}` |
| `POST /api/trash/:id/restore` | 救回（只限管理員），恢復為只手動查價；已有相同商品時回 409 `code: DUPLICATE`，帶 `{confirmDuplicate: true}` 再送才救回 |
| `DELETE /api/trash/:id` | 立即永久刪除（只限管理員）：商品自己的資料一起刪，操作紀錄、`listing_classifications`、`search_cache` 保留 |
| `PUT／DELETE /api/tracked/:id/judgments` | 人工判斷 `{source, listingKey, verdict: same｜other_package｜not_same, packageQuantity, packageUnit}`／恢復 |
| `POST /api/tracked/:id/manual`、`PUT／DELETE /api/tracked/:id/manual/:mid` | 手動比價 `{platform: shopee｜momo｜coupang｜other, seller, url, price, checkedAt(YYYY-MM-DD), note}`；修改與刪除帶 `revision` |
| `GET /api/pending` | 所有追蹤商品的待確認候選（依商品分組，含蝦皮／momo／酷澎各幾筆）與總數（導覽徽章）；不含測試商品。`?view=matched`：看圖後直接計入、還沒有人核對過的（最近 60 筆與總數，V1.19.0） |
| `PUT／DELETE /api/tracked/:id/page-checks` | 頁面核對價 `{source, listingKey, runId, available, price, checkedOn(YYYY-MM-DD，30 天內), note}`／取消（`?source=&listingKey=`）|
| `PUT／DELETE /api/tracked/:id/variant-prices` | 確認「可能是規格價」的價格是真的 `{source, listingKey, runId}`（記下目前價格，價格變了要再確認）／取消確認 |
| `GET /api/admin/database`、`PUT /api/admin/settings`、`POST /api/admin/rekey` | 資料庫管理（只限管理員）：大小、各表筆數、保留期限；整理飛比轉址連結要帶頁面上看到的 `expectedLinks`，筆數變了回 409 |

新增、修改、手動比價、判斷、設定規格、立即查價都寫 audit（舊的「調整售價」紀錄仍可在操作紀錄看到）；從 CY Web 讀到的售價更新快取不是使用者操作，不寫 audit；排程自動查價的紀錄在 `tracked_runs`（`trigger='schedule'`），不寫 audit。

## 介面（V1.4.0）

- 導覽：查價（預設首頁）、追蹤商品、待確認（徽章）、垃圾桶（管理員）、系統。「系統」分「操作紀錄」「資料庫」兩個頁籤，資料庫頁籤只給管理員（V1.10.1，使用者 2026-12-13）。左邊目錄與深淺色切換為 CYID 共用元件（V1.13.4）。手機寬度的垃圾桶與操作紀錄一筆兩三行、操作在右邊，不左右捲動（V1.13.5）。
- **查價**：關鍵字＋來源（全部／momo／蝦皮／酷澎）；結果一張表（來源標籤、名稱、賣家、價格、規格、操作），來源／價格／名稱可排序，可依來源篩選；各來源狀態一行提示；momo 可載入更多；每列可「設定規格」「不使用」「加入追蹤」；無查詢時列出最近查價。
- **追蹤商品**：我的售價分蝦皮／momo（MO店+）／酷澎，依 CY Web 品號從 CY Web 讀取（見「CY Web 連動」），CY Web 該平台網路價留空或填 0＝該平台不比價（V1.10.2），查價時也不查該平台、候選不進待確認（V1.10.3）；沒有品號就沒有自己的售價。共用關鍵字（必填）＋進階的 momo／飛比覆寫。每平台各自比較「我的售價」與「該平台最新一次查價的同規格中位數」：差距 =（我的 − 中位數）÷ 中位數，≥ 5% 以警示色顯示（V1.11.0 起；之前比最低價，使用者 2026-12-13 改成中位數，因為總有人開不賺錢的超低價）。列表同時顯示中位數與最低價。手動比價（蝦皮／momo／酷澎）查價日期在 30 天內計入該平台同規格比較，超過顯示「已過期，不計入」，「其他」平台只列出。列表一件兩行，上次與下次查價合成一欄；手機是同一張表，只顯示我的售價與差距，中位數、最低價、查價時間點進商品看（V1.13.5）。列表預設「最需要注意」：先依三平台最大正差距，再依待確認筆數，再依名稱。
- **頁面核對價**（V1.13.0，使用者 2026-12-14）：人在商品頁看到的現價比查價結果準（飛比有時間差，多規格商品只給最低的選項價）。候選記了頁面價，核對日起 30 天內用它取代查價結果的價格；標「頁面上已沒有這個選項」的 30 天內不計入。套用規則只在 `public/compare.js` 的 `withPageChecks`。
- **自家賣場與換算**（V1.12.0，使用者 2026-12-13）：自家賣場名單上的賣場（名稱相同，或勾「名稱包含就算」；V1.14.0）、或逐筆標成「自家賣場」的商品，不列入候選也不算市場價。同規格（含手動比價）不到 3 筆的平台，「其他包裝」換算成我們的規格一起算（多盒組÷盒數、不同片數×我們的片數），標「含換算 N 筆」，候選顯示原規格與換算價。
- **待確認**（V1.10.5）：一張表，每件商品一列，分蝦皮／momo／酷澎筆數與合計，整列點進逐筆確認；手機是同一張表，收起合計與時間（V1.13.5）。查價最久的排在最前面。逐筆確認時上方並排我們的商品照和賣場圖（V1.19.0）。
- **系統 › 資料庫**（管理員，V1.10.5）：用量卡片（大小、總筆數、1 GB 提醒線），資料表分「商品與查價」「判斷與比價」「停用的 Grok 助手」「紀錄與設定」四組，每列有保留多久；保留期限設定、整理蝦皮與酷澎連結。
- **商品詳情**：三張平台卡、走勢圖、候選商品（待確認／同規格／其他包裝／不相關／不是同一商品）、手動比價表、售價調整紀錄（來自 CY Web）。
- **走勢圖**（`public/chart.js`，原生 SVG，不用圖表套件）：市場最低價（實線）、中位數（虛線，預設隱藏）、我的售價（同色粗階梯線）、手動比價（圓點）；可切換各線與 3 個月／1 年／全部；滑鼠移過（手機點按）顯示當日各線數值。平台顏色固定：蝦皮 `#EE4D2D`、momo `#B5179E`、酷澎 `#346AFF`，只用於標籤、線條與卡片色條；主色為 petrol `#0F5E73`。
- 手機（≤ 820px）導覽收進抽屜，頁面與清單都不橫向捲動；不用一筆一張大卡片（V1.13.5）。

### fetcher（Vercel）

`fetcher/` 沒有網頁，只接受 Worker 帶簽章的請求：`POST /v1/momo`（`{"keyword","page"}`）、`POST /v1/feebee`（`{"keyword"}`）；其他路徑 404、GET 一律 405。簽章：header `x-cypd-timestamp`（Unix 秒）與 `x-cypd-signature`（hex HMAC-SHA256，key＝`CYPD_FETCHER_SECRET`，訊息＝`timestamp + "." + raw body`）；時間差超過 300 秒或簽章不符回 401，未設 secret 回 503。momo 以 never-primp 模擬 Chrome 142／Windows（HTTP/2）、飛比用一般 HTTPS GET，解析邏輯由 sandbox 原樣搬移。

部署步驟（使用者授權後）：

1. Vercel 建立專案，Root Directory 指到 `apps/CYPriceDesk/fetcher`（Python 3.12、`requirements.txt`、`vercel.json`）。Production Branch 為 `main`；Settings 的 Ignored Build Step 選「Only build production」（2026-11-19 設定）。專案連的是整個 CYapps，否則其他專案分支推送也會建 Preview，而較舊的分支沒有 `fetcher/`，會以「Root Directory does not exist」失敗。這個設定只能在 Vercel 做，`vercel.json` 位於 Root Directory 內，對沒有該目錄的分支無效。
2. 在 Vercel 專案設定環境變數 `CYPD_FETCHER_SECRET`（隨機長字串）。
3. GitHub Environment `cypricedesk-production` 新增 secret `CYPD_FETCHER_SECRET`（同一個值）。fetcher 網址（HTTPS）設在 Cloudflare Worker 的變數 `CYPD_FETCHER_URL`（不放 GitHub variable）。部署 workflow 會在 deploy 後以 `wrangler secret put` 從 stdin 寫入 Worker secret，不印出。

來源限制：momo 為公開搜尋展示價，飛比為商品級第三方參考價；兩者都不等於結帳價、會員價或逐規格價格，也可能被站方限制（此時進入冷卻、不重試）。

## 追蹤商品與排程

**自動分組**（沿用 `catalog-core.js` 的 `parseTitle`，判斷在 `src/grouping.js`）：同規格（型號、包裝數量、單位、已設定的規格屬性都一致）進入比價；其他包裝只供參考；待確認等人工判斷；標題不含型號者為無關。人工判斷以「追蹤商品＋來源＋商品識別」保存，下次查價自動套用，標題變了就回到待確認。商品識別（`catalog-core.js` 的 `toListings`，V1.14.0）：momo 用品號；蝦皮、酷澎用飛比連結解析出的商品編號，解析不出就用平台＋賣家＋標題＋圖片網址算出的固定識別碼（飛比的轉址連結每次都不同，不能用）。圖片換了而識別碼變時，`src/listing-carry.js` 依同平台、同標題、同賣家把判斷、頁面核對價、價格確認接過去；不是一對一就不套用，回到待確認。

**看圖判斷**（V1.17.0，`src/photo-match.js`，預設關閉）：`app_settings` 的 `photo_matching` 是 `on`（或 `trial`，只算列出的品號）、而且商品在 CY Web 有商品照時才啟用，其他商品照上面的規則分組。文字只刪掉型號或尺寸（`src/specs.js`）明顯不同的；其他等 `listing_matches` 的看圖結果，沒有結果或結果過期（賣場標題、賣場圖、我們的規格、商品照編號有一樣變了）列「等看圖」。有把握是同一件，而且尺寸、盒數、每盒片數核對得上才計入；其餘待確認。人工判斷永遠優先。

**交給 GPT 看圖**（V1.18.0，`src/match-jobs.js`）：管理員在「資料庫」頁的「看圖判斷」連接 Offhand、選要交給哪一個 GPT（預設 `dot`）、選關閉／試跑／全部。每 10 分鐘一輪：先把商品照剛補上、剛換掉或剛關閉的商品重新分組（每輪 5 件），再收答案，最後送新的。
- 一個任務最多 10 筆賣場、同時最多 4 個任務、一輪最多送 2 個、一天最多 100 個。任務裡只有品名、規格、賣場標題和圖片網址，沒有任何價格、成本或帳號。
- 有把握而直接計入的，列在「待確認」頁的「看圖算進來的」，兩張圖並排給人核對（V1.19.0）；按「正確」或改判都存成人工判斷，之後不再列出，也不再受看圖結果影響。
- 答案只收固定格式、而且編號在這一批裡的；其他文字一律不理。存進 `listing_matches` 的同時重新分組，並記一筆「看圖判斷」操作紀錄，操作人是「系統（GPT 看圖）」。
- 兩小時沒回、對方說做不到、或漏答的，之後再送；同一筆漏答三次就進「待確認」。整批都沒回時一次只試一批，不算在三次裡。
- 任務網址裡的商品照是短期簽章網址，只能看那一件商品目前的封面照，3 小時後失效，照片換掉就馬上打不開。
- 連線授權以 AES-GCM 加密存在 `service_credentials`，金鑰只在 Worker secret `CYPD_VAULT_KEY`；授權失效時自動停止送出，並在設定裡顯示「需要重新連接」。

**排程**：Worker Cron `*/5 * * * *`，逢 10 的那幾次查價（另外幾次只做看圖判斷，V1.18.0）；查價只在臺北時間 08:00–22:00 執行，每次最多處理 1 個到期的啟用商品，而且只排至少一個平台有網路價（大於 0）的商品（V1.14.0）；每次查 momo 第 1 頁與飛比（有效關鍵字＝個別覆寫，否則共用關鍵字；走與 `/api/search` 同一個 `querySource`），完整品名一筆都沒有時隔 15 秒用放寬的字（`src/keywords.js`）再查一次，放寬找到的一律待確認。查完 `next_run_at` 為隨機 7–14 天後；來源被限制、節流或失敗則 1 小時後只重查那個來源，momo 讀不出商品的頁面隔天補查一次。某平台一筆都沒有時沿用上次清單，連續三天都沒有才清掉（狀態記在 `tracked_products.source_state_json`）。

**垃圾桶**：同一個 Cron 每次最多永久刪除 5 個進垃圾桶超過 30 天的商品（不限時段），每個商品一個 `DB.batch()`，以系統身分 `system` 記 `tracked.purge`。

**儲存**：`price_observations`（同規格每一筆，走勢圖資料來源）、`tracked_runs` 只增不刪；`group_summaries` 自 V1.14.0 起不再寫入（沒有畫面讀它）；`latest_candidates` 每個商品只留目前的候選清單，查價時只寫有變動的列。我的售價每次調整寫入 `my_price_changes`（含平台）。

**保留期限（V1.9.0，使用者 2026-12-13）**：商品還在（含垃圾桶）的操作紀錄、和商品無關的操作紀錄永久保留；商品永久刪除時標記它的紀錄（`audit_log.product_purged_at`），從那天起保留 5 年後刪除。歷史價格超過 365 天的，每件商品每個平台每天只留一筆摘要（最低價、`median_price`、`sample_count`），規格價不算進去。兩個期限在「資料庫」頁可改（`app_settings`）。同一個 Cron 在臺北時間 03:00–05:00 每次整理一批（操作紀錄最多 500 筆、最多 10 件商品），每批和一筆 `retention.run` 紀錄在同一個 `DB.batch()`。

**可能是規格價**（`compare.js` 的 `variantPrices`）：同規格價格至少兩筆、某筆比中位數低 30% 以上，就不計入最低價與走勢圖；有人確認（`price_confirmations`）而且價格沒變才計入。

**測試商品**（`tracked_products.is_test`，只有管理員能改）：照常查價，但只在「測試商品」篩選裡出現，不進待確認。

**CY Web 連動（V1.10.0，使用者 2026-12-13）**：售價只在 CY Web 商品頁修改，價格觀測室不能改。CY Web 平台以 id 對應（1 蝦皮、2 momo、3 酷澎）。
- 列表與明細每次開啟都從 CY Web 讀最新售價並更新快取（`my_price_*`、`cyweb_status`、`cyweb_synced_at`）；讀不到 CY Web 時顯示上次讀到的售價與時間，頁面照常可用。
- 調價紀錄只存在 CY Web；明細的紀錄與走勢圖「我的售價」線讀 CY Web，讀不到時走勢圖改用查價快照。
- 一個 CY Web 品號只對應一件追蹤商品（垃圾桶裡的不算，partial unique index）；品號被占用時新增、修改與救回都回 409。
- 「從 CY Web 帶入」只帶名稱、型號（＝CY Web 規格）與包裝單位，包裝數量由人確認；CY Web 商品頁的「價格觀測室」按鈕開 `/?cyweb=<品號>`：已追蹤就開明細，沒有就開新增並帶入；未登入時登入後回到同一個網址。
- CY Web 只提供固定欄位（品號、品名、規格、單位、是否停用、三平台網路售價、網路價調價紀錄），不提供成本、毛利、批發價等。

**CY Web 通知（V1.11.0，使用者 2026-12-13）**：CY Web 的鈴鐺只提醒「哪個商品要看」，點了開價格觀測室那一件；通知裡沒有價格，比價只留在價格觀測室。
- 每小時整點那一輪排程查價後（V1.13.2 起；之前每 10 分鐘，整份清單每次讀約 2 萬列），`src/cyweb-alerts.js` 把要看的商品整份送給 `CYWEB_NOTIFY.replaceAlerts([{itemNo, signature}])`。要看＝連動、不是測試商品、CY Web 讀得到，且任一個有比價的平台比中位數高 ≥ 5%（`isWarn`，和列表紅字同一條線）。
- `signature` 是紅色平台與其市場中位數的 SHA-256 前 12 bytes，CY Web 只拿來判斷「變了沒」；變了，看過的人會再收到。
- CY Web 讀不到（任一連動商品 `cyweb.live === false`）時這一輪不送；送失敗不影響查價。CY Web 那邊誰收得到、怎麼顯示見 chihyuan-web `docs/architecture/HOME_HUB.md`。

## 本機開發與驗證

```sh
cd apps/CYPriceDesk
npm install
npm test            # node --test：compare、catalog-core、Worker、查價、追蹤商品
python -m unittest discover -s fetcher/tests   # 需先 pip install -r fetcher/requirements.txt
npm run build       # 產生 dist/
python3 ../../.github/scripts/scan-public-package.py dist
```

- `npm run dev` 以 `wrangler dev` 啟動 Worker 與本機 D1，需要先設好 `CF_*` 環境變數（值與部署相同，本機測試可用假值；`CF_IDENTITY_SERVICE` 必須是可用的 CYID Worker 才能真正登入）。先以 `npm run db:migrate:local` 套用 migration。
- 沒有 CYID 時，可用測試替身起本機 server：`PORT=4173 SEED=1 NO_GAP=1 node tests/support/local-server.mjs`（任何員工編號與密碼都能登入，資料為記憶體內假資料），本機 server 的 fetcher 是回傳 fixture 的假實作，不連任何外部網站（`NO_GAP=1` 可略過 15 秒間隔，供截圖用）。再用 Playwright 執行 `NODE_PATH=<playwright 套件目錄> TEST_BASE_URL=http://localhost:4173 node tests/ui.test.cjs`（需帶 `SEED=1`；加 `SHOT_DIR=<目錄>` 會輸出 1440／390 截圖）。

## 候選商品的人工操作

| 接口 | 用途 |
| --- | --- |
| `PUT／DELETE /api/tracked/:id/judgments` | 判斷候選（同規格、其他包裝、不是同一商品、自家賣場）與恢復 |
| `DELETE /api/tracked/:id/candidates/:source/:listingKey` | 以 `runId` 刪除這一輪的一筆候選 |
| `DELETE /api/tracked/:id/candidates?group=pending` | 依確認時的候選快照清除單一商品全部待確認 |
| `DELETE /api/tracked/:id?revision=…` | 刪除追蹤商品：移到垃圾桶 30 天，停止排程，到期由排程永久刪除 |

Grok Bot 試點（V1.6.0）已在 V1.15.0 拿掉。舊任務的資料表先留著、不再寫入，匯出備份後於下一版刪除；採用過的判斷、價格紀錄與舊操作紀錄保留。

## 部署

部署需使用者授權。從 `main` 手動觸發 `CYPriceDesk Deploy`，或用 GitHub Connector 的 `update_ref` 將 `deploy/cypricedesk-production` 以 `force=false` 快轉到最新 `main` 的完整 SHA。快轉會觸發同一份 workflow。它會核對事件 SHA、checkout 及遠端 `main` 完全相同，套用 D1 migration 並部署 Worker，最後讀取正式站的 `/release.json` 核對版本、Build 與提交。

部署用的 Worker 名稱、D1 名稱與 ID、Identity service 名稱、Application／Workspace ID、入口網址與 fetcher 網址**不經 GitHub variables**（公開 repo 的 Actions log 會在 `::add-mask::` 之前明文印出 job `env`）：workflow 只帶公開主機名稱 `price.chihyuancm.com`，由 `.github/scripts/resolve-deploy-runtime.mjs` 以 Cloudflare API（唯讀 GET）查出目前服務該主機名稱的 Worker 與其 bindings（`DB` d1、`IDENTITY` service、`CYID_APPLICATION_ID`／`CYID_WORKSPACE_ID`／`CYWEB_PORTAL_URL`／`CYPD_FETCHER_URL` plain_text）、`/d1/database/{id}` 與帳號 workers.dev 子網域；`CYWEB` binding 指向的 CY Web Worker 以 `CYWEB_PORTAL_URL` 的主機名稱查 custom domain 得到（第一次加上這個 binding 時也能解析），先全部 `::add-mask::` 再寫入 `GITHUB_ENV`，之後才渲染設定。要改任何 binding，須先在 Cloudflare 改，部署才會沿用；source 只放 placeholder，不得 commit。

### GitHub Environment `cypricedesk-production`

Secrets：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`CYPD_FETCHER_SECRET`。

Worker secret `CYPD_VAULT_KEY`（V1.18.0）不放 GitHub：部署流程發現 Worker 上沒有時自己產生一把寫進去，之後不再動，也沒有人看得到。要作廢時刪掉它再部署一次，然後在「看圖判斷」重新連接。

Variables：無（部署識別碼全部在部署時從 Cloudflare 解析並先遮蔽；舊的 `CF_*` variables 待首次部署 log 驗證乾淨後可刪除，清單見 `TODO.md`）。

### 部署後

- CYID Application、D1、Environment、自訂網域與 Vercel fetcher 已於 2026-11-16～17 設定完成；部署識別碼改為部署時從 Cloudflare 解析（見上）。
- 2026-11-18 改版後第一次部署的 log 已確認不含識別碼，「每次部署後刪除該次 run 的 log」的做法已停止。
- 部署後實機確認：登入、查價（各來源）、追蹤商品、立即查價、手動比價、待確認與操作紀錄。
- V1.10.0 起要**先部署 CY Web（含具名入口 `PriceDeskReader`）再部署價格觀測室**，否則 `CYWEB` binding 讀不到，畫面會顯示「暫時讀不到 CY Web」。
- V1.11.0 起 CY Web 也要先有具名入口 `PriceDeskNotifier`（chihyuan-web V0.33.29），`CYWEB_NOTIFY` 與 `CYWEB` 指向同一個 CY Web Worker，部署解析不用另設。
- V1.16.0 的商品照要 CY Web V0.34.40 以上（`PriceDeskReader.getPhotoThumb`）；先部署價格觀測室也不會壞，只是全部顯示「還沒有商品照」。

Copyright © 2026 C.C. Liu, Chihyuan Co. All Rights Reserved. 授權以 repository 根 `LICENSE` 為準。
