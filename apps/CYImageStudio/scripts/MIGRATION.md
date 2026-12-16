# 舊版試算表離線轉檔

建議直接在 Google 試算表分別下載「設定」「預設排版」「儲存排版」三個分頁的 CSV，依分頁名稱命名（例如 設定.csv），置於同一資料夾。GAS 每格最多 45,000 字元，Excel 單格上限 32,767 字元，請勿經 Excel 另存。只有各格都低於上限時才可用 xlsx 當來源。在 scripts 目錄以 Python 3.10 以上執行，指定 Git 目錄外尚未存在的輸出資料夾，父目錄須存在。

```sh
python -m pip install openpyxl Pillow
python -m unittest test_migrate -v
python migrate.py "D:/source" "D:/private-export"
```

上例最後一行的路徑須改成實際的外部絕對路徑。原檔、輸出與縮圖均不可提交或附在 PR。

| 舊分頁 | 轉出內容 |
| --- | --- |
| 設定 B 欄起逐列串接 | 第 1–5、10–13 列為共用 PNG，標章裁透明邊。第 6–9、14–19 列為個人背景。 |
| 預設排版 B1:B13 | 共用 studio/manifest.json，首圖獨家在第 2 列、嚴選在第 5 列 |
| 儲存排版 B1:E13（相容排版） | personal.zip 內 manifest.json，保留名稱、縮圖與舊時間 |

V0.1.0 仍讀取根目錄的 `manifest.json`。先完成轉檔，再將輸出目錄 `r2/studio/` 上傳到既有私有 R2 的 `studio/`，先傳圖片，核對檔名、尺寸和數量後，最後上傳 `studio/manifest.json`。確認清單與圖片齊全，才可部署 V0.2.0。提前上傳不影響 V0.1.0。若先部署，新版只讀 `studio/manifest.json`，現有底圖和標章將無法顯示。

V0.2.0 上線並登入確認底圖和標章顯示正確後，使用者可自行刪除根目錄的 V0.1.0 舊檔（`manifest.json`、底圖、標章）。新版不再讀取這些檔案。

平台尺寸另由 public/platforms.json 決定。不要公開 bucket。

personal.zip 可能含其他人的共用存檔，先人工核對歸屬，勿上傳到 R2 或直接轉交。local 是待匯入的本機擁有者標記。由備份與還原匯入後改用登入者的擁有者欄位。無資料的格子略過。新版時間為轉檔時間，legacyTime 保留原顯示字串。圖層座標沿用 1080 方形畫布，保留各軸縮放及圖像實際尺寸。PNG 採無損最佳化，檔案不保證小於原 JPG。


V0.3.0 讀取舊版座標時轉換為 Fabric 物件位置、比例和角度。規格圖只使用 spec_layout_1。匯入 personal.zip 僅還原個人排版和背景，忽略作品及商品照。
