# CYImageStudio TODO

## 目前基準

- 正式站：**V1.0.6**，2026-12-27 由 #731 合併並部署。V1.0.3 起右上角帳號選單、V1.0.6 起左邊目錄與深淺色切換改用 CYID 共用元件，並支援深色（畫布與輸出圖片不受影響）。
- [ ] 使用者在正式站看目錄、手機滑出選單與深色畫面。

## V0.3.0

[工作單及驗收紀錄](docs/work-orders/WO-0.3.0.md) · [素材轉檔](scripts/MIGRATION.md)

- 已合併並部署，之後的版本見 `CHANGELOG.md`。
- 正式驗收須在私有環境以完整素材及舊版成品做像素比對。未設定的四個平台保持停用。
- 舊版共用背景與個人存檔需要先確認歸屬再匯入，不自動散發。
- 部署後在正式環境確認 `/_cyid/ui/account-menu/v1.js` 回 200、帳號選單顯示正常且 Chrome console 無 CSP 錯誤。

## 等使用者決定

- 部署後依工單第 7 節驗證正式素材、蝦皮遮擋與注音選字。
- Excel 匯入欄位及順序是否調整。
- 後續是否支援商品自動去背。
- GAS 舊版與新版並行多久。

## 未來改 D1

- layouts、assets 兩表以 (owner, id) 作主鍵，保留 version、createdAt、updatedAt、payload，assets 另存私有物件鍵與雜湊。圖片位元組留在私有物件儲存。
- Worker 提供兩類資源的清單、讀寫、刪除 API，依 CYID 決定 owner，依修改時間檢查衝突。替換 Store 實作，保留編輯器呼叫介面。
- 先備份 IndexedDB，由使用者選擇搬移，按資產、排版順序分批上傳，以穩定 id 去重，核對筆數與雜湊後再由使用者決定是否清除本機資料。
- 共用存檔另建 grants(resourceType, owner, resourceId, grantee, permission)，預設私人，由擁有者授予及撤銷讀取或編輯權。
