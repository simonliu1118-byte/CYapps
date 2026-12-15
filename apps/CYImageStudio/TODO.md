# CYImageStudio TODO

## 要人工做的事

- 人工建立 R2 私有 bucket、設定 `CF_TEMPLATE_BUCKET` secret、上傳正式素材（步驟見 README「上線前要做的設定」）。

## 等使用者決定

- App 圖示 `IMG`（玫瑰色，相框＋山與太陽）是否採用；採用後由 AITeam `shared/cy-visual/icon-family` 收錄為家族成員並產生 PNG／ICO 全套。
- 子網址是否用 `img.chihyuancm.com`、中文顯示名稱。
- 誰可以用（CY ID 開放給哪些帳號）。
- 設計文件第十一節其餘決定：規格圖／藝廊圖、平台尺寸、Excel 欄位、去背、GAS 版並行多久。

## 第一期（等 Apps Script 原始碼）

- 從 GAS 版轉入素材與 13 種預設版型（先首圖 5 種）：素材與 `manifest.json` 上傳到 R2 bucket，不進 Git。
- 編輯器基本功能（拖曳、縮放、旋轉、圖層、復原）。
- 多平台尺寸輸出、文字自動縮放。
- 本機儲存（IndexedDB）與備份匯出／匯入。
