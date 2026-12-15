# CYImageStudio V0.2.0 第一期工作單與完成報告

承接 #704，工作單由 Simon 在對話提供。範圍為 GAS 套版功能、CY Web 介面、離線轉檔及本機批次出圖。禁止合併、部署、連商品庫、建立 Cloudflare 資源或 D1。

## 驗收對照與重現

| GAS 或新增需求 | 新版位置與驗證操作 | 預期結果 |
| --- | --- | --- |
| 首圖 | 首圖逐一切換四種排列，切換獨家／嚴選，勾選台灣製造 | 對應 5 個 preset，橘框及四賣點限寬，兩行大小交換 |
| 規格 | 逐一切換四模式，改名稱、尺寸、參數，取消注意事項 | 位置變動，警告與文字一起隱藏 |
| 藝廊 | 四種模式、四個標章、兩行主副標、三組內文及備註 | 標章互斥，內文可隱藏、左右對齊或置中 |
| 自由創作 | 多次新增各文字類型，切換色票、輸入色碼 | 各自可編輯、改色、刪除，清空背景不移除物件 |
| 商品照 | 拖入帶透明邊 PNG 與 JPG，調陰影四項 | 透明邊裁除，模糊、位移、透明度反映在輸出 |
| 編輯器 | 解鎖後拖曳、Shift 縮放、Ctrl 旋轉、Alt 暫停吸附，方向鍵、Ctrl+Z/Y，選圖層調順序、重設、置中 | 旋轉後仍可命中，長字縮排換行，輔助線不進入成品；鎖定仍可動商品照 |
| 背景 | 各類開啟背景，新增、刪除、改用空白 | 各四格，首圖第一格無上傳刪除入口 |
| 存檔 | 每個模式四格，輸入 16 字、儲存、覆蓋、讀取、刪除、重置預設 | 限 15 字，含縮圖時間，重載後保留，排版不帶商品照 |
| 作品 | 存作品後重新載入，開啟、修改再下載 | 本機保存，可更新或另存 |
| 匯入與批次 | 下載 CSV 範本、貼多列、讀 xlsx、拖入同名照片、微調一列 | 表格縮圖更新，未配對顯示缺少檔名，其他列不變 |
| 下載 | 選蝦皮及 MO店+，分別產生 PNG、JPG、單張與 ZIP | 1080、1000 方圖，另四平台無尺寸不可選 |
| 備份 | 匯出完整與僅排版 ZIP，在新瀏覽器匯入 | 本機擁有者改為匯入者，不含 R2 原始檔 |
| 管理員 | 依 scripts/MIGRATION.md 轉檔 | 圖片、預設排版與個人資料分開；以設定檔取代舊尺寸表 |
| 登入 | tests/worker.test.js 使用假 IDENTITY 測試首頁及 R2 GET、HEAD | 未登入不讀 R2，登入後不快取私有回應 |
| 字型 | 檢查 Network 讀取 vendor/tc.ttf，待字型就緒再出圖 | 同源 Noto Sans TC，字重依各文字類型設定 |

## 驗證

在專案目錄執行，下列瀏覽器檢查使用 Chrome 與合成測資，無正式帳號及 R2 連線。

```sh
node --test tests/*.test.js
python -m pip install openpyxl Pillow
python -m unittest discover -s scripts -v
node scripts/build.mjs
npm install --ignore-scripts --no-save --package-lock=false playwright@1.56.1
python scripts/fixtures.py
node scripts/smoke.cjs
python scripts/fixtures.py check
```

本機 Node 16 passed、Python 2 OK、Chrome PASS。兩列兩平台 ZIP 解碼後為兩張 1080 與兩張 1000 方圖。截圖由 scripts/smoke.cjs 產生於 artifacts，見 PR。

## 待驗證

舊版分頁中 B1:B13 讀取時沒有預設 JSON。正式底圖與標章未上傳，無正式新舊圖逐像素驗收。腳本的預設值已作為佔位排版參照，新增加的規格模式與藝廊變體需要美編確認。舊版共用試算表改成各自瀏覽器，需備份搬移。此版無 D1、線上管理頁、商品庫或去背服務。原部署流程直接寫入主機名稱，修正為僅從 Environment secret CF_CYIMAGESTUDIO_CUSTOM_DOMAIN 取用。原有八項之外需補此項，未新增或變更環境。等待 Claude Code 審查及 Simon 確認。
