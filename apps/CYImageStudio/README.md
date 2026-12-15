# CYImageStudio（商品圖套版工具）

網路賣場商品圖自動套版工具的新版，取代 Google Apps Script 版。中文名稱「商品圖套版工具」是暫定名稱。

- 網址（預定）：`https://img.chihyuancm.com/`
- 版本：見 `VERSION`／`BUILD`
- 永久規則：`PROJECT_RULES.md`；待辦：`TODO.md`

## 架構

- 一支 Cloudflare Worker：檢查 CY Web 登入、提供網頁與共用素材。沒有資料庫（不用 D1／KV／R2），不連 CYWEB 商品資料。
- 圖片在瀏覽器合成（`public/compose.js`），網頁接線在 `public/app.js`。
- 共用底圖、標章與預設版型放在 `public/templates/`，清單是 `public/templates/manifest.json`。這個路徑由 Worker 先檢查登入才提供；其他網頁檔案（程式外殼、樣式、圖示、`release.json`）不含公司素材，直接提供。
- 登入照價格觀測室：未登入時導向 CY Web `/sso`，回到 `/auth/sso/callback` 以交換碼經 private `IDENTITY` binding 兌換成本 App 自己的 Session（cookie `cyis_session`）。

## 目前狀態（V0.1.0 骨架）

- 已有：登入閘門、登出、`/api/me`、受登入保護的素材路徑、一個佔位版型（非正式素材）與兩個平台尺寸（蝦皮 1080×1080、MO店+ 1000×1000）、簡單的預覽與 PNG 下載。
- 還沒有：正式素材與版型、編輯器、批次、本機儲存與備份。等 Apps Script 原始碼後依設計文件第一期做。

## 正式素材放哪裡（待決定）

CYapps 是 **Public** repository，放進 Git 的檔案任何人都能在 GitHub 上看到與下載，網站的登入檢查擋不到 GitHub。因此正式公司素材（志遠獨家、志遠嚴選、金牌／銀牌標章、Logo 等）在決定存放方式前**不要提交到這裡**；`public/templates/` 目前只有佔位檔。可選方式見 `TODO.md`。

## 上線前要做的設定

1. **CY Web 登記 App**（Super Admin，在 CY Web 的 App 登記）：Application ID 例如 `CYIMAGESTUDIO`，英文名稱 `CYImageStudio`，中文名稱（暫定「商品圖套版工具」），回跳網址 `https://img.chihyuancm.com/auth/sso/callback`；再開放給要用的員工（Application Access）。
2. **GitHub Environment** `cyimagestudio-production`（CYapps → Settings → Environments），建立以下 secrets：
   - `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`（可與價格觀測室使用相同權限範圍的 token：Workers 編輯與自訂網域）
   - `CF_WORKER_NAME`（新 Worker 名稱）
   - `CF_IDENTITY_SERVICE`（CYID 正式 Worker 名稱，與價格觀測室相同）
   - `CF_CYID_APPLICATION_ID`（第 1 步登記的 ID）
   - `CF_CYID_WORKSPACE_ID`（與價格觀測室相同）
   - `CF_CYWEB_PORTAL_URL`（CY Web 網址，例如 `https://<CY Web 網域>/`）
3. **Cloudflare 自訂網域**：第一次部署時 wrangler 會依設定把 `img.chihyuancm.com` 綁到新 Worker，不需另外先建立。
4. **第一次部署**：合併後從 Actions 手動執行 `CYImageStudio Deploy`（只能在 `main`）。依 `REPO_POLICY.md` §3，第一次部署後要下載完整 log，用實際值比對確認沒有外洩識別碼。

## 開發

```
node --test tests/*.test.js
```

測試不需要安裝套件。部署設定由 `scripts/render-wrangler.mjs` 從環境變數產生，原始碼只有 `wrangler.template.jsonc` 的佔位值。
