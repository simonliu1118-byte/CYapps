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

## 完成報告 · V0.2.0 Build 1

依 67833209 審查結果返修，VERSION 維持 0.2.0，BUILD 為 1。僅修改審查指定範圍。

| 項目 | 修改與驗證 |
| --- | --- |
| 1 中文輸入 | public/app.js 的一般輸入與 compositionend 共用寫入函式，組字結束亦套用 5／15 字限寬。scripts/smoke.cjs 只新增一段 CDP 組字操作。Chrome 輸入 a商品後畫布已更新，切換規格圖再回首圖，欄位與畫布像素一致。 |
| 2 素材順序 | README、scripts/MIGRATION.md 及 PR 說明統一為轉檔、先圖後清單、再部署。核對 V0.1.0 根目錄與 V0.2.0 的 studio/ 路徑不同，驗收後才可自行清理舊檔。未操作 R2。 |
| 3 字型 | scripts/vendor.mjs 在寫入 tc.ttf 前核對 11,941,968 bytes 與 SHA-256 `864727d210d54f2537bbe23b3a839436c3992af72de9322af5270897246bd44f`。固定 Google Fonts 版本 99c71a05，同次 CI 的建置及 Wrangler 各下載一次，兩次雜湊一致。 |
| 4 診斷 | cyimagestudio-deploy.yml 與 cyimagestudio-check.yml 透過 sed 遮蔽 env.X 的括號值，啟用 pipefail。dry-run 通過，日誌含遮蔽標記，未見已知網域、bucket 或測試設定值。未執行正式部署。 |
| 5 公開網址 | README 已核對首頁、回跳網址及主機名稱為 img.chihyuancm.com。部署仍使用 Environment secret。 |
| 6 待決事項 | TODO 恢復「等使用者決定」四項，保留 D1 搬移待辦。 |
| 7 舊佔位檔 | 移除 public/templates 下的根清單與 placeholder/background.svg。worker.test.js 及 templates.test.js 改驗證 studio/manifest.json、空佔位清單與登入後的 R2 優先讀取。移除後本機 Node 16/16、Chrome PASS。 |

[返修驗證](https://github.com/simonliu1118-byte/CYapps/actions/runs/49608036731) 執行上述專案檢查，輸出 pass 16、Ran 2 tests、PASS、PNG ZIP and JPEG dimensions OK、Worker dry-run passed。固定雜湊後的最終檢查與截圖連結見 PR #705。未合併、未部署，交 Claude Code 複審。

## 審查紀錄（審查者填）

### V0.2.0（2026-12-15，Claude）

- 結論：**不通過，返修為 V0.2.0 Build 1**（`BUILD` 改 1，`VERSION` 不變）。審查 PR #705 head `2b2fa459` 對 `main` 的全部差異；本機 Node 16/16、Python 2/2 通過，Chrome 以 CDP 模擬注音輸入實測第 1 項。
- 確認沒問題、不要改動的部分：Worker 登入與 R2 讀取規則（未登入不讀 R2）、CSP、字型與 JSZip 同源提供、公司素材不進 Git、轉檔拒絕輸出到 Git 目錄、備份還原只能覆蓋個人背景與 `photo-*`、部署缺 `CF_CYIMAGESTUDIO_CUSTOM_DOMAIN` 時在產生設定就停止。

#### 必須修正

1. **中文輸入法輸入的文字不會寫入排版**（`public/app.js` 文字欄位 `oninput`，約第 139–150 行）。`e.isComposing` 時直接 `return`，但 Chrome 選字確定後只送 `compositionend`，不再送一次 `input`，所以注音／倉頡打的字只留在輸入框，`l.values` 沒變，預覽、存檔、下載都沒有這些字。實測：先打 `a`，再用輸入法打「商品」，輸入框顯示「a商品」，切換分頁再切回只剩「a」；不用輸入法直接插入同樣文字則正常。
   - 修法：把現有 `oninput` 的寫入邏輯抽成一個函式，`oninput`（非組字時）與 `compositionend` 都呼叫它。字數限制（賣點 5、最大賣點 15）也要在 `compositionend` 套用。
   - 驗收：`scripts/smoke.cjs` 加一段，用 CDP `Input.imeSetComposition` 後 `Input.insertText` 輸入中文，切換分頁再切回，欄位值與畫面都要保留。只加這一段，不另加其他測試。
2. **部署後現有底圖會消失，上線順序必須寫清楚**。新版只讀 R2 的 `studio/manifest.json`，不再讀根目錄 `manifest.json`；正式環境 R2 目前是 V0.1.0 的根目錄配置（使用者已上傳，網站可看到底圖）。若先部署 V0.2.0、尚未上傳 `studio/`，網站會變成沒有任何公司素材。
   - 修正 `scripts/MIGRATION.md`、`README.md`「上線前要做的設定」、PR 說明：順序改為「轉檔 → 上傳 `studio/` 到 R2（先圖片、後 `studio/manifest.json`）→ 才部署 V0.2.0」，刪掉「只在授權上線後才上傳」的說法（`studio/` 不影響 V0.1.0，可以先傳）。
   - 寫明根目錄 V0.1.0 舊檔（`manifest.json`、底圖、標章）在 V0.2.0 上線並確認後可由使用者自行刪除，程式不會再讀。
3. **字型檔沒有核對雜湊**（`scripts/vendor.mjs`）。`tc.ttf` 影響輸出圖片，依 `REPOSITORY_RULES.md` §5.1 要核對 byte size 與 SHA-256，與 JSZip 同樣做法。目前固定 commit 的檔案：11,941,968 bytes（SHA-256 由執行者下載後計算並寫入）。`OFL.txt`、`JSZip-LICENSE.txt` 不需要。

#### 一併處理（小項）

4. **部署失敗時沒有任何訊息**（`.github/workflows/cyimagestudio-deploy.yml`）。`wrangler deploy >/dev/null 2>&1` 讓失敗原因完全看不到。改回 V0.1.0 的做法：輸出經 `sed` 把 `env.X (...)` 的值換成 `(value hidden)` 後照常顯示（2026-12-15 第一次正式部署已確認此做法沒有外洩）。主機名稱改由 secret 提供後也會被遮蔽，不需要再整段丟棄。CI 的 dry-run 同樣處理。
5. **README 不要把網址改成 `<本站網域>`**：`img.chihyuancm.com` 是公開網址（CY Web 程式目錄也公開列出），改回實際網址。`CF_CYIMAGESTUDIO_CUSTOM_DOMAIN` 改用 secret 可以保留。
6. **TODO 被刪掉的「等使用者決定」恢復**：規格圖／藝廊圖新增模式需美編確認、Excel 欄位、去背、GAS 版並行多久。
7. **移除用不到的舊佔位檔**：`public/templates/manifest.json` 與 `public/templates/placeholder/` 新版已不讀，刪除並同步調整 `tests/worker.test.js`、`tests/templates.test.js` 用到它們的地方（改用 `templates/studio/manifest.json`）。

#### 不需處理（審查者記錄，不在本次範圍）

- 字型 11.9 MB 讓第一次載入較慢；IndexedDB 中拖入過的商品照不會自動清除；登入後素材改為 `no-store`。這三項留待使用者決定，不要在本次自行加功能或上限。

#### 返修交付

- 只改上列 1–7 項，`BUILD` 改 1，`CHANGELOG.md` 記 V0.2.0 Build 1。
- 在本工作單「審查紀錄」之前新增「## 完成報告 · V0.2.0 Build 1」一節，逐項說明修改位置與驗證結果；推送到同一分支，PR #705 CI 通過後交 Claude 複審。
- 仍然不合併、不部署、不動 R2。

### V0.2.0 Build 1（2026-12-15，Claude）

- 結論：**通過**（待 Simon 同意合併）。審查 `67833209..e218d7b5` 的差異，只動了上次列出的 1–7 項；PR head `e218d7b5` 的 CYImageStudio Check（含 smoke 的 CDP 組字段）與 Governance Check 通過；本機 Node 16/16 通過。
- 逐項確認：
  1. 中文輸入：`oninput`（非組字）與 `compositionend` 共用 `commitText`，限寬一併套用。以上次重現問題的同一支腳本（先打 `a`，CDP 組字輸入「商品」，切換分頁再切回）實測，修正前只剩「a」，修正後保留「a商品」。Firefox 在 `compositionend` 後另送一次非組字 `input`，兩次寫入結果相同，不影響。
  2. 上線順序：README 第 4 步與 `MIGRATION.md` 一致，「轉檔 → 先圖片後 `studio/manifest.json` → 才部署」，並註明根目錄舊檔確認後可自行刪除。
  3. 字型：審查者自行下載固定 commit 的 `NotoSansTC[wght].ttf`，11,941,968 bytes、SHA-256 `864727d2…46bd44f`，與 `vendor.mjs` 一致。
  4. 部署輸出：改回 sed 遮蔽 `env.X` 值並加 `pipefail`，失敗時看得到原因。另查 2026-12-15 V0.1.0 正式部署日誌，`workers_dev: false` 下 wrangler 不輸出 workers.dev 網址，拿掉子網域遮蔽步驟不會外洩；主機名稱改為 secret 後也會被遮蔽。
  5–7：README 網址、TODO「等使用者決定」、舊佔位檔與對應測試均已處理。
- 小地方（不需返修）：`tests/worker.test.js` 的 fake bucket 第一行多一個空白縮排；測試名稱仍寫「退回內建佔位檔」。
- 合併後上線前提醒：先依 README 第 4 步把 `studio/` 上傳到 R2，並新增 Environment secret `CF_CYIMAGESTUDIO_CUSTOM_DOMAIN`，兩者完成後才部署。`BUILD` 為 1，正式發布前依 `REPOSITORY_RULES.md` §6 由 Simon 決定版本身分。
