-- 商品照（V1.16.0，使用者 2026-12-28：CY Web 的商品照當比對標準）。只加一個欄位。
-- CY Web 封面照的編號，和售價一樣是讀 CY Web 時順手記下的副本；空白 = 還沒有商品照。換照片編號就會變，之後看圖判斷靠它知道要重看。
ALTER TABLE tracked_products ADD COLUMN cyweb_photo_id TEXT NOT NULL DEFAULT '';
