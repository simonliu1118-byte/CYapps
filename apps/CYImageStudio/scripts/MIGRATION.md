# 舊版試算表離線轉檔

用 Google 試算表下載 Microsoft Excel (.xlsx) 副本，直接轉檔，避免 Excel 重新儲存截斷長字串。在 scripts 目錄以 Python 3.10 以上執行，指定 Git 目錄外尚未存在的輸出資料夾，父目錄須存在。

```sh
python -m pip install openpyxl Pillow
python -m unittest test_migrate -v
python migrate.py source.xlsx "D:/private-export"
```

上例最後一行的路徑須改成實際的外部絕對路徑。原檔、輸出與縮圖均不可提交或附在 PR。

| 舊分頁 | 轉出內容 |
| --- | --- |
| 設定 B 欄起逐列串接 | 第 1–5、10–13 列為共用 PNG，標章裁透明邊。第 6–9、14–19 列為個人背景。 |
| 預設排版 B1:B13 | 共用 studio/manifest.json，首圖獨家在第 2 列、嚴選在第 5 列 |
| 儲存排版 B1:E13（相容排版） | personal.zip 內 manifest.json，保留名稱、縮圖與舊時間 |

只在授權上線後，由管理員在既有私有 R2 的物件頁上傳 r2 目錄內的 studio 資料夾，鍵為 studio/檔名。先傳 PNG，核對尺寸、數量後再傳 studio/manifest.json。保留原根目錄 manifest.json，待新版讀取器完成才切換。不要公開 bucket。

personal.zip 可能含其他人的共用存檔，先人工核對歸屬，勿上傳到 R2 或直接轉交。local 是待匯入的本機擁有者標記。網站匯入尚未接線。無資料的格子略過。新版時間為轉檔時間，legacyTime 保留原顯示字串。圖層座標沿用 1080 方形畫布，保留各軸縮放及圖像實際尺寸。PNG 採無損最佳化，檔案不保證小於原 JPG。
