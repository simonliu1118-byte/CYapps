-- V1.9.0（待改清單第 11、19、26 項）。只新增欄位和資料表，不改也不刪現有資料。
-- 第 26 項：管理員可把商品標成測試商品，不列入清單統計與待確認、不排程查價，垃圾桶可一次永久刪除。
ALTER TABLE tracked_products ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;
-- 第 19 項：人確認過「這個低價是真的」的候選；價格變了就要再確認。
CREATE TABLE price_confirmations (
  product_id TEXT NOT NULL,
  source TEXT NOT NULL,              -- momo / shopee / coupang
  listing_key TEXT NOT NULL,
  price REAL NOT NULL,               -- the price that was confirmed
  confirmed_at TEXT NOT NULL, confirmed_by TEXT NOT NULL,
  PRIMARY KEY (product_id, source, listing_key)
);
-- 第 11 項：保留期限等設定值（key → 文字），管理員在「資料庫」頁修改。
CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL, updated_by TEXT NOT NULL
);
-- 第 11 項：商品永久刪除時，它的操作紀錄記下刪除時間；保留期限從這天起算。NULL = 商品還在（含垃圾桶）或不屬於任何商品，永久保留。
ALTER TABLE audit_log ADD COLUMN product_purged_at TEXT;
CREATE INDEX idx_audit_product_purged ON audit_log(product_purged_at) WHERE product_purged_at IS NOT NULL;
-- 第 11 項：超過保留期限的歷史價格每天每平台只留一筆摘要（price = 最低價，median_price = 中位數，sample_count = 筆數）。
ALTER TABLE price_observations ADD COLUMN median_price REAL;
ALTER TABLE price_observations ADD COLUMN sample_count INTEGER;
