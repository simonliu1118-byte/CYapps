# CYImageStudio TODO

## 等使用者決定

- 正式素材存放方式（CYapps 是 Public，見 README）：
  1. 素材放在 Cloudflare R2 私有 bucket，Worker 登入後才讀取（免費額度內，換素材只要上傳檔案、不用重新發布；但會多一個 Cloudflare 資源）。
  2. 程式移到 Private 的 CYapps_pvt，素材跟程式放一起（需 CYapps_pvt 治理變更）。
  3. 接受素材在 GitHub 公開可下載，照原計畫放在 `public/templates/`。
- 子網址是否用 `img.chihyuancm.com`、中文顯示名稱。
- 誰可以用（CY ID 開放給哪些帳號）。
- 設計文件第十一節其餘決定：規格圖／藝廊圖、平台尺寸、Excel 欄位、去背、GAS 版並行多久。

## 第一期（等 Apps Script 原始碼）

- 從 GAS 版轉入素材與 13 種預設版型（先首圖 5 種）。
- 編輯器基本功能（拖曳、縮放、旋轉、圖層、復原）。
- 多平台尺寸輸出、文字自動縮放。
- 本機儲存（IndexedDB）與備份匯出／匯入。
- 正式 App 圖示（目前 `public/icon.svg` 是暫用）。
