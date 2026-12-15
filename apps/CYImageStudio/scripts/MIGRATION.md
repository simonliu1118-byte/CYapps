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

只在授權上線後，由管理員在既有私有 R2 的物件頁上傳 r2 目錄內的 studio 資料夾，鍵為 studio/檔名。先傳 PNG，核對尺寸、數量後再傳 studio/manifest.json。新版只讀取 studio/manifest.json，平台尺寸另由 public/platforms.json 決定。不要公開 bucket。

personal.zip 可能含其他人的共用存檔，先人工核對歸屬，勿上傳到 R2 或直接轉交。local 是待匯入的本機擁有者標記。由備份與還原匯入後改用登入者的擁有者欄位。無資料的格子略過。新版時間為轉檔時間，legacyTime 保留原顯示字串。圖層座標沿用 1080 方形畫布，保留各軸縮放及圖像實際尺寸。PNG 採無損最佳化，檔案不保證小於原 JPG。
