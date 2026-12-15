# CYImageStudio TODO

## 要人工做的事

- 人工建立 R2 私有 bucket、設定 `CF_TEMPLATE_BUCKET` secret、上傳正式素材（步驟見 README「上線前要做的設定」）。

## 等使用者決定

- 子網址是否用 `img.chihyuancm.com`、中文顯示名稱。
- 誰可以用（CY ID 開放給哪些帳號）。
- 設計文件第十一節其餘決定：規格圖／藝廊圖、平台尺寸、Excel 欄位、去背、GAS 版並行多久。

## 第一期（已取得 Apps Script 原始碼）

- 從 GAS 版轉入素材與 13 種預設版型（首圖 4 模式含 5 套預設值，轉檔見 [操作說明](scripts/MIGRATION.md)）：素材與 `manifest.json` 上傳到 R2 bucket，不進 Git。
- 編輯器基本功能（拖曳、縮放、旋轉、圖層、復原）。
- 多平台尺寸輸出、文字自動縮放。
- 本機儲存（IndexedDB）與備份匯出／匯入。

## 未來改 D1

- layouts、works、assets 三表以 (owner, id) 作主鍵，保留 version、createdAt、updatedAt、payload，assets 另存私有物件鍵與雜湊。圖片位元組留在私有物件儲存。
- Worker 提供三類資源的清單、讀寫、刪除 API，依 CYID 決定 owner，依修改時間檢查衝突。替換 Store 實作，保留編輯器呼叫介面。
- 先備份 IndexedDB，由使用者選擇搬移，按資產、排版、作品順序分批上傳，以穩定 id 去重，核對筆數與雜湊後再由使用者決定是否清除本機資料。
- 共用存檔另建 grants(resourceType, owner, resourceId, grantee, permission)，預設私人，由擁有者授予及撤銷讀取或編輯權。
