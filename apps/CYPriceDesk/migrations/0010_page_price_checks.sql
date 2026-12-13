-- 頁面核對價（V1.13.0，使用者 2026-12-14：「你如果都用我的電腦核對了，蝦皮頁面就是真正的真實數據啊／飛比是撈資料可能會有時間差」）
-- 人在商品頁上看到的現價。核對日起 30 天內，用這個價格取代飛比的價格算進比價（同規格與換算都是）；
-- available=0 表示商品頁上已經沒有這個選項（例如酷澎不再賣 4 盒組），這 30 天內不計入。
CREATE TABLE page_price_checks (
  product_id TEXT NOT NULL,
  source TEXT NOT NULL,              -- momo / shopee / coupang
  listing_key TEXT NOT NULL,
  available INTEGER NOT NULL DEFAULT 1,
  price REAL,                        -- 頁面上的價格；available=0 時為 NULL
  search_price REAL,                 -- 核對當時查價結果（飛比）的價格，對照用
  checked_on TEXT NOT NULL,          -- 在商品頁看到這個價格的日期（台北日期 YYYY-MM-DD）
  note TEXT NOT NULL DEFAULT '',
  checked_at TEXT NOT NULL, checked_by TEXT NOT NULL,
  PRIMARY KEY (product_id, source, listing_key)
);
