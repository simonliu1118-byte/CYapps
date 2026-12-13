-- 自家賣場不計入、其他包裝換算（V1.12.0，使用者 2026-12-13）
-- own_stores：我們在各平台的賣場名稱。查價抓到這些賣場的商品直接不列入候選、不比價。
-- listing_judgments.verdict 多一種 own（這筆是自家賣場，例如酷澎經飛比只顯示「Coupang 酷澎」、看不出賣場名稱時由人標記）。
-- box_count / content_quantity：其他包裝的盒數與每盒片數，換算價格用（Grok 判讀時填，人可修改）；留空時由包裝數量推算。
CREATE TABLE own_stores (
  source TEXT NOT NULL,              -- shopee / momo / coupang
  name TEXT NOT NULL,                -- 賣場名稱，比對時忽略空白與大小寫
  created_at TEXT NOT NULL, created_by TEXT NOT NULL,
  PRIMARY KEY (source, name)
);
INSERT INTO own_stores (source, name, created_at, created_by) VALUES ('coupang', '志遠醫療器材行', '2026-12-13T18:00:00.000Z', 'system');
INSERT INTO audit_log (at, actor_employee_id, actor_name, action, entity_id, before_json, after_json)
  VALUES ('2026-12-13T18:00:00.000Z', 'system', '系統（版本更新）', 'own_store.create', 'coupang:志遠醫療器材行', NULL, '{"source":"coupang","name":"志遠醫療器材行"}');
ALTER TABLE listing_judgments ADD COLUMN box_count REAL;
ALTER TABLE listing_judgments ADD COLUMN content_quantity REAL;
