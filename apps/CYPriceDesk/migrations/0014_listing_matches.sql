-- 看圖判斷的結果（V1.17.0，使用者 2026-12-28 的新流程）。只新增一張表，預設不啟用，沒有任何既有資料會改變。
-- 一件追蹤商品對一筆賣場一列。人的判斷仍在 listing_judgments，永遠優先於這裡。
-- *_snapshot 和 photo_id 是判斷當時的賣場標題、賣場圖片、我們的規格和我們的商品照；有一樣變了就不再採用，等重新看圖。
CREATE TABLE listing_matches (
  product_id TEXT NOT NULL,
  source TEXT NOT NULL,
  listing_key TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('same','different','unclear')),
  confident INTEGER NOT NULL CHECK (confident IN (0,1)),
  units INTEGER CHECK (units IS NULL OR units > 0),        -- 這個價格一共買到幾個我們的包裝單位（盒、捲…），看不出來是空的
  content INTEGER CHECK (content IS NULL OR content > 0),  -- 每個包裝裡有幾片／入，看不出來是空的
  spec TEXT NOT NULL DEFAULT '',                           -- 圖片或標題上讀到的尺寸，例如 M、7.5cm
  reason TEXT NOT NULL DEFAULT '',
  title_snapshot TEXT NOT NULL,
  image_snapshot TEXT NOT NULL,
  standard_snapshot TEXT NOT NULL,
  photo_id TEXT NOT NULL,
  judged_at TEXT NOT NULL,
  PRIMARY KEY (product_id, source, listing_key)
);
