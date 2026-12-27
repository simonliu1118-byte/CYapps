-- 修好查價來源（V1.14.0，使用者 2026-12-28：「可以先改」「比價不管分類，只比有填寫網路價的」）。只加欄位、補舊資料，不刪任何人工判斷。
-- 飛比給的轉址網址每次查都不一樣，用網址認賣場的判斷，下一次查價就對不上。改用固定的識別碼（public/catalog-core.js 的 toListings），
-- 舊判斷在下一次查價時用「平台＋賣家＋標題」接回來（src/listing-carry.js），所以判斷、頁面核對價、價格確認都要記住賣家和標題。

ALTER TABLE listing_judgments ADD COLUMN seller TEXT;                 -- 判斷當時的賣家；NULL = 舊資料查不到
ALTER TABLE page_price_checks ADD COLUMN seller TEXT;
ALTER TABLE page_price_checks ADD COLUMN title_snapshot TEXT;
ALTER TABLE price_confirmations ADD COLUMN seller TEXT;
ALTER TABLE price_confirmations ADD COLUMN title_snapshot TEXT;
ALTER TABLE latest_candidates ADD COLUMN image TEXT NOT NULL DEFAULT '';          -- 賣場圖片的原始網址，之後給看圖判斷用
ALTER TABLE tracked_products ADD COLUMN source_state_json TEXT NOT NULL DEFAULT '{}';  -- 各平台連續幾次沒找到、哪個來源要補查（src/tracking-run.js）
ALTER TABLE own_stores ADD COLUMN match TEXT NOT NULL DEFAULT 'exact';            -- exact 名稱相同／contains 名稱包含就算

-- 補舊判斷的賣家：先找同一筆候選或價格紀錄；都沒有時，同商品同平台只有一筆候選是同標題，才用那一筆的賣家。查不到就留 NULL，
-- 下一次查到同標題的賣場會回到待確認並說明原因，不會自動套用。
UPDATE listing_judgments SET seller = COALESCE(
  (SELECT c.seller FROM latest_candidates c WHERE c.product_id=listing_judgments.product_id AND c.source=listing_judgments.source AND c.listing_key=listing_judgments.listing_key),
  (SELECT o.seller FROM price_observations o WHERE o.product_id=listing_judgments.product_id AND o.source=listing_judgments.source AND o.listing_key=listing_judgments.listing_key ORDER BY o.id DESC LIMIT 1),
  (SELECT CASE WHEN COUNT(*)=1 THEN MAX(c.seller) END FROM latest_candidates c WHERE c.product_id=listing_judgments.product_id AND c.source=listing_judgments.source AND c.title=listing_judgments.title_snapshot));

UPDATE page_price_checks SET title_snapshot = COALESCE(
  (SELECT c.title FROM latest_candidates c WHERE c.product_id=page_price_checks.product_id AND c.source=page_price_checks.source AND c.listing_key=page_price_checks.listing_key),
  (SELECT j.title_snapshot FROM listing_judgments j WHERE j.product_id=page_price_checks.product_id AND j.source=page_price_checks.source AND j.listing_key=page_price_checks.listing_key),
  (SELECT json_extract(a.after_json,'$.title') FROM audit_log a WHERE a.action='page_check.set'
    AND a.entity_id=page_price_checks.product_id||':'||page_price_checks.source||':'||page_price_checks.listing_key ORDER BY a.id DESC LIMIT 1));
UPDATE page_price_checks SET seller = COALESCE(
  (SELECT c.seller FROM latest_candidates c WHERE c.product_id=page_price_checks.product_id AND c.source=page_price_checks.source AND c.listing_key=page_price_checks.listing_key),
  (SELECT j.seller FROM listing_judgments j WHERE j.product_id=page_price_checks.product_id AND j.source=page_price_checks.source AND j.listing_key=page_price_checks.listing_key),
  (SELECT CASE WHEN COUNT(*)=1 THEN MAX(c.seller) END FROM latest_candidates c WHERE c.product_id=page_price_checks.product_id AND c.source=page_price_checks.source AND c.title=page_price_checks.title_snapshot));

UPDATE price_confirmations SET
  title_snapshot=(SELECT c.title FROM latest_candidates c WHERE c.product_id=price_confirmations.product_id AND c.source=price_confirmations.source AND c.listing_key=price_confirmations.listing_key),
  seller=(SELECT c.seller FROM latest_candidates c WHERE c.product_id=price_confirmations.product_id AND c.source=price_confirmations.source AND c.listing_key=price_confirmations.listing_key);

-- 我們自己的蝦皮賣場不列入比價（使用者 2026-12-13）。蝦皮賣場名稱前後常加字，用「名稱包含」認。
INSERT INTO own_stores (source, name, created_at, created_by, match) VALUES ('shopee', '志遠書局', '2026-12-28T00:00:00.000Z', 'system', 'contains')
  ON CONFLICT(source, name) DO UPDATE SET match='contains';
DELETE FROM latest_candidates WHERE source='shopee' AND instr(replace(seller,' ',''), '志遠書局') > 0;
INSERT INTO audit_log (at, actor_employee_id, actor_name, action, entity_id, before_json, after_json)
  VALUES ('2026-12-28T00:00:00.000Z', 'system', '系統（版本更新）', 'own_store.create', 'shopee:志遠書局', NULL, '{"source":"shopee","name":"志遠書局","match":"contains"}');
