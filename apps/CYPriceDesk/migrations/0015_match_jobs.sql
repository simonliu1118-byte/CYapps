-- 把看圖的工作交給 GPT（Offhand）並收回答案（V1.18.0，使用者 2026-12-28 的新流程）。只新增，沒有既有資料會改變；預設關閉。
-- 目前的候選是用哪一張 CY Web 商品照分組的；'' = 照原本的規則，沒有走看圖判斷。
ALTER TABLE tracked_products ADD COLUMN photo_match TEXT NOT NULL DEFAULT '';
-- 每 10 分鐘要找一次「照片和分組對不上」的商品，靠這兩個索引就不用掃整張表。
CREATE INDEX idx_tracked_photo_due ON tracked_products(id) WHERE photo_match<>cyweb_photo_id;
CREATE INDEX idx_tracked_photo_match ON tracked_products(id) WHERE photo_match<>'';

-- 一批工作 = Offhand 的一個任務。sending：正要送出，還不知道對方有沒有收到。
CREATE TABLE match_jobs (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('sending','sent','done','missed')),
  agent TEXT NOT NULL,
  task_ref TEXT NOT NULL DEFAULT '',        -- Offhand 任務編號
  item_count INTEGER NOT NULL,
  answered_count INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL,
  closed_at INTEGER
);
CREATE INDEX idx_match_jobs_sent ON match_jobs(sent_at);
CREATE INDEX idx_match_jobs_status ON match_jobs(status, closed_at);
-- 批次裡的每一筆賣場。送出當時的標題、圖片、我們的規格和商品照一起記下，答案回來時照這份存。
CREATE TABLE match_job_items (
  job_id TEXT NOT NULL,
  no INTEGER NOT NULL,                      -- 給 GPT 的固定編號
  product_id TEXT NOT NULL,
  source TEXT NOT NULL,
  listing_key TEXT NOT NULL,
  title_snapshot TEXT NOT NULL,
  image_snapshot TEXT NOT NULL,
  standard_snapshot TEXT NOT NULL,
  photo_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','answered','missed')),
  PRIMARY KEY (job_id, no)
);
CREATE INDEX idx_match_job_items_listing ON match_job_items(product_id, source, listing_key);

-- 對外服務的授權，加密後才存（src/vault.js）；金鑰只在 Worker secret。
CREATE TABLE service_credentials (
  name TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('pending','connected','expired')),
  sealed TEXT NOT NULL,
  expires_at INTEGER NOT NULL,              -- pending：核准期限；connected：短期授權到期
  lock_until INTEGER NOT NULL DEFAULT 0,    -- 換新授權時只讓一個執行去換
  problem TEXT NOT NULL DEFAULT '',         -- 對方最近一次拒絕的原因，給管理員看
  updated_at TEXT NOT NULL, updated_by TEXT NOT NULL
);
