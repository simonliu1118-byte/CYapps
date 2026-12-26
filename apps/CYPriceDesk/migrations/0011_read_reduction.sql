-- 降低 D1 讀取量（V1.13.2，使用者 2026-12-26：「你直接在這邊改」）
-- 清單每次都要知道每件商品最近一次查價的結果；原本用視窗函數把 tracked_runs 全表排序，查價紀錄越多讀越多
-- （正式資料 2026-12-26：1,103 筆讀 8,498 列，每天多 84 筆）。改成查價時順手記在商品上，清單直接讀。
ALTER TABLE tracked_products ADD COLUMN last_momo_status TEXT;      -- 最近一次查價的 momo 狀態（含 skipped）；NULL = 還沒查過
ALTER TABLE tracked_products ADD COLUMN last_feebee_status TEXT;    -- 最近一次查價的飛比狀態
ALTER TABLE tracked_products ADD COLUMN last_momo_ok_at TEXT;       -- momo 最後一次可用（ok／no_match／no_price）的完成時間
ALTER TABLE tracked_products ADD COLUMN last_feebee_ok_at TEXT;     -- 飛比最後一次可用的完成時間

UPDATE tracked_products SET
  last_momo_status = (SELECT momo_status FROM tracked_runs r WHERE r.product_id = tracked_products.id ORDER BY started_at DESC, rowid DESC LIMIT 1),
  last_feebee_status = (SELECT feebee_status FROM tracked_runs r WHERE r.product_id = tracked_products.id ORDER BY started_at DESC, rowid DESC LIMIT 1),
  last_momo_ok_at = (SELECT max(finished_at) FROM tracked_runs r WHERE r.product_id = tracked_products.id AND momo_status IN ('ok','no_match','no_price')),
  last_feebee_ok_at = (SELECT max(finished_at) FROM tracked_runs r WHERE r.product_id = tracked_products.id AND feebee_status IN ('ok','no_match','no_price'));

-- 清單的同規格／其他規格候選（幾十筆）與待確認筆數，改走索引，不再兩次掃整張 latest_candidates。
CREATE INDEX idx_latest_candidates_grp ON latest_candidates(grp, product_id);
