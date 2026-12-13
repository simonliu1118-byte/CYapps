-- CY Web 連動第一階段（V1.10.0，使用者 2026-12-13）
-- 售價只在 CY Web 修改：my_price_* 改為「從 CY Web 讀到的售價」快取，另記讀取狀態與時間；
-- 每次查價留下當時的售價快照；價格觀測室自己的手動調價紀錄移除（正式資料 2026-12-13 查為 0 筆）。
ALTER TABLE tracked_products ADD COLUMN cyweb_status TEXT NOT NULL DEFAULT '';   -- '', ok, inactive, not_found
ALTER TABLE tracked_products ADD COLUMN cyweb_synced_at TEXT;                     -- 最後一次讀到 CY Web 的時間
ALTER TABLE tracked_runs ADD COLUMN my_prices_json TEXT;                          -- 查價當下的 CY Web 售價快照（只是副本）
-- 一個 CY Web 品號只對應一件追蹤中的商品（垃圾桶裡的不算）。
CREATE UNIQUE INDEX tracked_products_cyweb_item_no ON tracked_products(cyweb_item_no) WHERE cyweb_item_no <> '' AND deleted_at IS NULL;
DROP TABLE my_price_changes;
