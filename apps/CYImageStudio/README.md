# CYImageStudio（商品圖套版工具）

網路賣場商品圖自動套版工具的新版，取代 Google Apps Script 版。中文名稱「商品圖套版工具」是暫定名稱。

- 網址（預定）：`https://img.chihyuancm.com/`
- 版本：見 `VERSION`／`BUILD`
- 永久規則：`PROJECT_RULES.md`；待辦：`TODO.md`

## 架構

- 一支 Cloudflare Worker：檢查 CY Web 登入、提供網頁與共用素材。沒有資料庫（不用 D1／KV），不連 CYWEB 商品資料。
- 圖片在瀏覽器合成（`public/compose.js`），網頁接線在 `public/app.js`。
- 共用底圖、標章與預設版型放在 **Cloudflare R2 私有 bucket**（Worker binding `TEMPLATE_BUCKET`，只讀），網址路徑 `/templates/<key>` 對應 bucket 裡的 `<key>`，清單是 bucket 裡的 `studio/manifest.json`。Worker 先檢查登入才讀 bucket；bucket 裡沒有的檔案退回 `public/templates/` 的佔位檔（所以還沒上傳素材時，佔位版型照樣能用）。其他網頁檔案（程式外殼、樣式、圖示、`release.json`）不含公司素材，直接提供。
- 登入照價格觀測室：未登入時導向 CY Web `/sso`，回到 `/auth/sso/callback` 以交換碼經 private `IDENTITY` binding 兌換成本 App 自己的 Session（cookie `cyis_session`）。

## 商品圖工作區

V0.3.0 升級前請先下載需要保留的作品。開啟新版會刪除本機作品與商品照。排版與個人背景依 CY ID 分開存在目前瀏覽器，可從側欄匯出 ZIP。匯入舊備份會略過作品和商品照，同編號資料會覆蓋。

- 首圖有四款版型，一行加標章可切換志遠獨家或嚴選。兩個避開選項會推開重疊物件，紅框與淡色提示只供預覽。
- 規格圖採單一版面。藝廊四款共用座標，依序對應四張底圖。自由創作每種文字最多三件。
- 在畫布上方加入多張 PNG、JPEG 或 WebP 照片、選背景或解鎖排版。選取物件後使用浮動工具列。方向鍵微移 2 px，按住 Shift 移動 10 px。我的排版每款四格，保留位置與選項。
- 批次可下載 CSV 範本、貼上多列或讀取 Excel 第一張工作表。版型留白沿用目前排版，依檔名配對照片後可逐列微調。勾選多平台或多列會下載 ZIP。
- 預覽和輸出共用 Fabric.js 5.3.0 與 Noto Sans TC，同源載入。建置後於有 Playwright 和 Chrome 的環境執行 `node scripts/check-reference.cjs`，每個物件外框與字跡容許誤差 1 px。

## 正式素材放哪裡

CYapps 是 **Public** repository，放進 Git 的檔案任何人都能在 GitHub 上看到與下載，網站的登入檢查擋不到 GitHub。所以正式公司素材（志遠獨家、志遠嚴選、金牌／銀牌標章、Logo 等）**一律不提交到這裡**，只上傳到 R2 私有 bucket；`public/templates/` 只放佔位檔。

bucket 裡的檔案配置（key 就是 `/templates/` 後面的路徑）：

```
studio/manifest.json    ← 共用素材及預設排版
studio/<素材鍵>.png      ← 轉檔產生的檔案
```

上傳時只使用轉檔結果的 r2 子目錄，先放圖片，再換清單。個人 ZIP 不上傳。

## 上線前要做的設定

1. **CY Web 登記 App**（Super Admin，在 CY Web 的 App 登記）：Application ID 例如 `CYIMAGESTUDIO`，英文名稱 `CYImageStudio`，中文名稱（暫定「商品圖套版工具」），回跳網址 `https://img.chihyuancm.com/auth/sso/callback`；再開放給要用的員工（Application Access）。
2. **GitHub Environment** `cyimagestudio-production`（CYapps → Settings → Environments），建立以下 secrets：
   - `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`（可與價格觀測室使用相同權限範圍的 token：Workers 編輯與自訂網域）
   - `CF_WORKER_NAME`（新 Worker 名稱）
   - `CF_IDENTITY_SERVICE`（CYID 正式 Worker 名稱，與價格觀測室相同）
   - `CF_CYID_APPLICATION_ID`（第 1 步登記的 ID）
   - `CF_CYID_WORKSPACE_ID`（與價格觀測室相同）
   - `CF_CYIMAGESTUDIO_CUSTOM_DOMAIN`（本站完整主機名稱，不含協定與路徑。原骨架八項以外新增此項，正式發布前確認已設定。）
   - `CF_CYWEB_PORTAL_URL`（CY Web 網址，例如 `https://<CY Web 網域>/`）
   - `CF_TEMPLATE_BUCKET`（第 3 步建立的 R2 bucket 名稱）
3. **建立 R2 私有 bucket**（Cloudflare 主控台 → R2 → Create bucket，要在第一次部署前建好，部署不會自動建立）：
   - 名稱自訂，例如 `cyimagestudio-templates`（3–63 個小寫英數字或 `-`），填進第 2 步的 `CF_TEMPLATE_BUCKET`。
   - 建好後在 bucket 的 Settings 確認 **Public access 關閉**：不要開 `r2.dev` 網址、不要接自訂網域，素材只經 Worker 登入後提供。
   - `CLOUDFLARE_API_TOKEN` 若部署時回報沒有 R2 權限，在 token 權限加上 Account → Workers R2 Storage（Read 即可，部署只做綁定，不寫入）。
4. **轉檔並先上傳新版素材**。依[轉檔說明](scripts/MIGRATION.md)準備檔案。V0.1.0 仍讀取根目錄的 `manifest.json`。先完成轉檔，再將輸出目錄 `r2/studio/` 上傳到既有私有 R2 的 `studio/`，先傳圖片，核對檔名、尺寸和數量後，最後上傳 `studio/manifest.json`。確認清單與圖片齊全，才可部署 V0.2.0。提前上傳不影響 V0.1.0。若先部署，新版只讀 `studio/manifest.json`，現有底圖和標章將無法顯示。

   V0.2.0 上線並登入確認底圖和標章顯示正確後，使用者可自行刪除根目錄的 V0.1.0 舊檔（`manifest.json`、底圖、標章）。新版不再讀取這些檔案。
5. **部署與確認**。Claude Code 審核通過、Simon 同意並合併後，可從 `main` 手動執行 `CYImageStudio Deploy`，或確認 Environment 允許發布分支後，將 `deploy/cyimagestudio-production` 非強制快轉到最新遠端 `main`。兩個入口均核對完整 SHA。合併本身不發布。正式主機 `img.chihyuancm.com` 由 Environment secret 提供。依 `REPO_POLICY.md` §3 檢查完整發布日誌，確認沒有識別碼外洩。

## 圖示

`public/icon.svg`（網站 favicon、標題列、登入頁）與 `public/icon-256.png`（`apple-touch-icon`）依 AITeam `shared/cy-visual/icon-family` 的家族母版製作：識別字 `IMG`（Inter Black 轉外框）、下方相框＋山與太陽、玫瑰色 `#C7247A`。使用者 2026-12-15 核准，canonical source 是 AITeam `shared/cy-visual/icon-family/apps/image-studio/`（AITeam PR #87），本專案只複製 `IMG.svg` 與 `png/256.png`。CY Web 側欄要顯示此圖示，需在 chihyuan-web 的程式目錄加入本站網址（另開 PR）。

## 開發

```
node --test tests/*.test.js
```

Node 單元測試不需要安裝套件。部署設定由 `scripts/render-wrangler.mjs` 從環境變數產生，原始碼只有 `wrangler.template.jsonc` 的佔位值。
