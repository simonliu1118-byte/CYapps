# CYImageStudio Project Rules

本文件是 CYImageStudio 唯一的專案規則入口，只記錄 `apps/CYImageStudio/**` 的補充與例外。共通規則依根 `REPOSITORY_RULES.md`，repository-specific 政策依根 `REPO_POLICY.md`。現況、待辦與設定步驟記錄於 `README.md` 與 `TODO.md`，這些文件不新增永久規則。

## 1. 專案定位

- 網路賣場商品圖自動套版工具的改版（取代 Google Apps Script 版），英文名稱 CYImageStudio（使用者 2026-12-15）。中文顯示名稱尚未定案，暫用「商品圖套版工具」。
- 獨立小工具：不連 CYWEB 商品資料（使用者 2026-12-15）。

## 2. 技術架構

- 後端採 Cloudflare Workers，靜態網站由 Workers Static Assets 提供；前端採瀏覽器原生 HTML／CSS／JavaScript，不使用前端框架。
- 圖片在瀏覽器合成，`public/compose.js` 是唯一的合成實作，不建立第二套。畫布繪製與編輯使用 fabric.js 5.3.0（MIT，與舊版 Google Apps Script 版相同的繪圖程式庫），以固定版本建置時下載、核對 byte size 與 SHA-256，由本站同源提供，不從外部 CDN 載入（使用者 2026-12-16）。
- 首圖、規格圖、商品藝廊圖的成品須與舊版一致：物件的建立方式（字級、字重、顏色、原點、行高、橘框與警告圖示的尺寸）與預設座標照舊版程式碼，不得自行近似；以舊版輸出量得的元素位置為基準，CI 比對差距不得超過 1px（使用者 2026-12-16：「規格圖的文字都是算過位置的，不可以跑掉」）。
- 不使用 D1、KV 等伺服器端資料庫（使用者 2026-12-15）；個人的排版存檔與背景存在使用者瀏覽器，以匯出／匯入備份檔搬移。不提供作品紀錄（使用者 2026-12-16：做完都會下載留檔）。
- 正式共用素材（底圖、標章、Logo、預設版型與其 `manifest.json`）放在一個 Cloudflare R2 **私有** bucket，Worker 以 binding `TEMPLATE_BUCKET` 唯讀取用，所有人看到同一套，換素材只要上傳檔案、不用重新發布（使用者 2026-12-15：CYapps 是 Public，正式素材不得提交到 Git）。bucket 不得開 public access、r2.dev 網址或自訂網域；Worker 不寫入 bucket。bucket 與其中的檔案由人工建立與上傳，不由程式或 workflow 建立。
- `public/templates/` 只放非公司素材的佔位檔，作為 bucket 沒有該檔時的退回內容。

## 3. CYCloud Identity consumer contract

- 採用同 repository 的 `apps/CYCloudIdentity/docs/CONSUMER_INTEGRATION_STANDARD.md` 作為唯一 Shared Identity technical contract，並以 `CYID_CONSUMER_VERSION` 宣告實作的 consumer revision；不得另建 app-local Role／Session／App Access 語意。
- CYImageStudio 是 non-core consumer：first-login-required 一律 fail closed 並引導至 CY Web，不建立 Session；登入一律經 CY Web 入口（`/auth/sso/callback` 以交換碼兌換，本 App 不提供自己的登入頁），resolve、logout 與兌換都只透過 private `IDENTITY` Service Binding（使用者 2026-12-15 決定使用 CY Web 登入）。
- provider Session token 只存在 HttpOnly＋Secure cookie，不得進 localStorage、sessionStorage、URL、log 或 audit。
- 有 CYImageStudio Application Access 的人都可以使用全部功能，不依 Workspace Role 區分。

## 4. 共用素材

- `/templates/*`（共用底圖、標章、預設版型）只在 CYID Session 解析成功後提供：先讀 R2 bucket 同名 key，沒有才退回 `public/templates/` 的佔位檔；不得改由 Static Assets 或 R2 直接公開（使用者 2026-12-15：公司素材要登入後才拿得到）。

## 5. 公開安全與部署

- 合併與發布分離。經使用者授權後，可從 `main` 手動啟動 `.github/workflows/cyimagestudio-deploy.yml`，或將 `deploy/cyimagestudio-production` 非強制快轉至最新 `main` 的完整 SHA。兩個入口共用部署工作，發布前核對事件 SHA 與 checkout 皆為最新遠端 `main`。發布分支只用於指向已核對的 `main`。PR、一般分支 push 與 `main` 更新不觸發部署。
- Worker／Identity service 名稱、CYID Application／Workspace ID、CY Web 入口網址、R2 bucket 名稱只由 GitHub Environment `cyimagestudio-production` 的 secrets 注入，source 只放 placeholder；Cloudflare API token 只存在同一 Environment 的 secret，不得寫入 source、log 或 artifact。
