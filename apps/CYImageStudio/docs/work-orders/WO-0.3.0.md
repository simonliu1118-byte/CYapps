# WO-0.3.0 介面重新設計、改用 fabric.js、避開蝦皮廣告條與折扣標

- 狀態：V0.3.0 Build 1 返修完成，待 Claude Code 複審
- 分支：`cyimagestudio/v0.3.0`（已含設計稿、基準資料與警告圖示）　PR：#709
- 版本：`VERSION` 0.3.0、`BUILD` 0（介面整體重做，使用者明顯有感）
- 依據：
  - `apps/CYImageStudio/PROJECT_RULES.md` §2（治理 2.3.77，PR #708：繪圖改用 fabric.js 5.3.0、成品須與舊版一致、不提供作品紀錄）。**#708 合併前不要開始寫程式**；本單分支開工前先合併最新 `main`。
  - 設計稿 [`docs/design/UI_REDESIGN_V0.3.0.md`](../design/UI_REDESIGN_V0.3.0.md) 與模擬畫面 [`docs/design/mockup.html`](../design/mockup.html)。
  - 舊版 Google Apps Script 原始碼 `code.gs`、`index.html`、`script.html`、`style.html`：**不在 repo**，由使用者另外提供給執行者。所有繪圖細節以 `script.html` 為準。
  - CY Web 視覺規範（chihyuan-web `docs/architecture/CY_WEB_VISUAL_GUIDE.md`、`OVERLAY_FEEDBACK_FOUNDATION.md`），原生 JS 參考實作為 `apps/CYPriceDesk/public`。

## 0. 執行限制（必讀）

- 只在本分支提交並開 PR。不合併、不部署、不動 R2、不建立 Cloudflare 資源。
- 只改 `apps/CYImageStudio/**` 與 `.github/workflows/cyimagestudio-check.yml`（加入第 5.9 節的比對）。
- 測試、文件、截圖只用假資料與佔位素材；公司素材（底圖、標章、Logo）不得進 Git 或 PR 附件。舊版 GAS 原始碼也不提交。
- 不改變第 2 節已定案事項；確需偏離時在完成報告說明，交由審查決定。
- 不加多餘的測試與防護（`REPOSITORY_RULES.md` §11.4）：只做本單要求的功能與實際會發生的錯誤處理。測試只涵蓋第 6 節指定項目。
- commit 身分使用 repo 擁有者（`simonliu1118-byte`）。

## 1. 背景（使用者原話，2026-12-15～16）

- 「原版標章直接放在那邊比較好，不會因為選擇＋標章導致畫面跳動。」
- 「重製預設排版現在是用原生 alarm，請改成用 modal，一律不要使用原生的。」
- 「右上登入功能，請也使用 CYWEB 一樣的介面。基本規範、元件、畫面都要遵守 CYWEB 規定，只有配色可以有套版工具自己的特色。」
- 「填寫欄位本來是用 placeholder，現在版本是直接放了文字，這是錯的。」
- 「重製預設應該要放在畫布預覽那邊；復原和重做做成圖示按鈕；按鈕大小不一樣。」
- 「舊版規格圖就只有這樣，我不理解新版為什麼要把排版模式 1234 做上去。選擇背景的介面也不行。」
- 「不需要儲存作品功能，做完都會下載下來留檔。」
- 「背景和上傳商品照的按鈕移到右半邊，左半只負責文字。商品照允許上傳多張。」
- 「規格圖的文字都是算過位置的，不可以跑掉，請你參考原本的原始碼。」
- 「多做一個『避開蝦皮廣告條』功能……用勾選項，下面那條和上面的折扣標。」

審查者比對 V0.2.0 與舊版輸出（設計稿第 9 節）：V0.2.0 自行用原生 Canvas 排字，主標題垂直偏 5～12px、四大賣點偏 4～6px、規格圖注意事項圖示不同；商品藝廊圖版型 2～4 的位置也是自行編的（舊版四種版型位置相同）。

## 2. 已定案事項

1. **繪圖引擎**：fabric.js 5.3.0（`dist/fabric.min.js`，313,283 bytes，SHA-256 `48f8f0915beb512fc7fe1b48c0eeb075dd0803c790efdfd75cd007f9c3eea2ca`，MIT）。比照 JSZip 的做法：`scripts/vendor.mjs` 以 `https://cdn.jsdelivr.net/npm/fabric@5.3.0/dist/fabric.min.js` 下載、核對大小與 SHA-256 後寫入 `public/vendor/`，授權檔一併提供，由本站同源載入。`public/compose.js` 仍是唯一的合成實作，內部改用 fabric。
2. **成品與舊版一致**：首圖、規格圖、商品藝廊圖的物件建立方式與預設座標照舊版 `script.html`（第 5.2 節），不得近似。以 `tests/fixtures/gas-reference.json` 為基準，每個元素差距 ≤ 1px。
3. **介面**：照設計稿（外框、內容面板、畫布標題列、物件浮動工具列、對話框、手機版）。主色玫瑰色 `#C7247A`；其餘 tokens、字級、控制項高度、對話框結構照 CY Web；不做深色主題。
4. **首圖志遠標章**：非「一行＋標章」時，「志遠獨家／志遠嚴選」顯示為停用，不隱藏。
5. **規格圖**：只有 `spec_layout_1`，不顯示版型選擇。
6. **商品藝廊圖**：版型 1～4 物件位置相同（舊版 `applyGalleryHardcodedLayout` 只有一組），差別是預設背景：版型 N 預設用背景 N（舊版 `galleryBgModeMap`）。標章單選（無／金牌優質／金牌正品／銀牌正品／獨家經銷）。內文組用頁籤（內文 1～3，一次一組）。
7. **欄位**：一律空白開始；舊版預設文字改為 placeholder。預覽中空白欄位以範例字淡色（opacity 0.3）顯示；下載的圖片、縮圖、批次輸出不含範例字。
8. **商品照**：可多張（多選或多個檔案拖到畫布）；每張獨立物件。
9. **移除**：儲存作品、作品紀錄（IndexedDB `works`、備份中的作品）。保留：我的排版（每版型 4 格）、我的背景、批次出圖、備份與還原。
10. **避開蝦皮廣告條／折扣標**（首圖）：區域與調整見第 5.6 節。
11. **確認與錯誤**：不得使用 `alert`／`confirm`／`prompt`；一律用 CY Web 樣式對話框（第 5.8 節）。

## 3. 範圍

- `public/index.html`、`public/styles.css`：CY Web 外框（側欄、頂端列含個人選單）、內容面板、畫布面板、對話框容器。照設計稿與 CYPriceDesk 的 class 結構（`.btn`、`.segmented`、`.dialog-surface` 等），配色只換主色。
- `public/compose.js`：改用 fabric，依第 5.2 節建立物件；提供預覽用 `fabric.Canvas` 與輸出用（批次也用）`fabric.StaticCanvas`。
- `public/model.js`：版型、欄位、預設座標資料（照第 5.2 節），移除 V0.2.0 自行編的藝廊版型位置。
- `public/app.js`：介面接線、物件工具列、避開區域、我的排版、背景、下載、批次。依職責可拆檔，但每項只有一個實作。
- `public/store.js`：移除 `works`（IndexedDB 版本升 2，`onupgradeneeded` 刪除 `works` store）；備份只含我的排版與我的背景；還原接受 V0.2.0 的備份（忽略作品與商品照）。
- `public/batch.js`：沿用匯入格式，輸出改由 fabric 畫。
- `public/spec-warning.png`：舊版警告圖示（已放入，4,361 bytes，SHA-256 `28344c874223762a5d9eb6894b9ac0a9dec5245430da887f679fb713fce8bae8`）。
- `scripts/vendor.mjs`：加入 fabric.js。
- `scripts/check-reference.cjs`（新增）與 `.github/workflows/cyimagestudio-check.yml`：第 5.9 節的比對。
- `scripts/smoke.cjs`：依新介面更新既有的瀏覽器操作檢查（含 V0.2.0 Build 1 的中文輸入法段）。
- `tests/*.test.js`：移除對已刪功能的測試，其餘照第 6 節。
- `VERSION` 0.3.0、`BUILD` 0、`package.json`、`CHANGELOG.md`、`README.md`、`TODO.md`、`scripts/MIGRATION.md`（排版格式若有變）。

## 4. 不做

- 深色主題、管理員線上設定頁、D1、商品資料串接、去背服務。
- 規格圖版型 2～4。
- 作品紀錄。
- 不改 Worker 的登入、R2 讀取與部署 workflow（`cyimagestudio-deploy.yml`）。

## 5. 實作指引

### 5.1 畫布

- `fabric.Canvas` 1080×1080，`backgroundColor: '#ffffff'`，`preserveObjectStacking: true`，CSS 縮放到畫布區（同舊版 `initFabricCanvas`）。
- 字型 `fontFamily: 'Noto Sans TC'`，由 `public/vendor/tc.ttf` 以 `@font-face` 提供，`document.fonts.load` 完成（700、900、500）後才建立文字物件。
- 選取外觀用主色 `#C7247A`（`borderColor`、`cornerColor`、`transparentCorners: false`）。舊版在畫布上自繪的按鈕（陰影、置中、重置、圖層、刪除）改成設計稿的浮動工具列（HTML），不用 fabric 自訂 controls 畫按鈕。
- 排版鎖定時：版面物件 `selectable/evented: false`，商品照仍可操作（同舊版 `toggleLock`）。切換圖類或版型時一律回到鎖定。

### 5.2 物件（照舊版 `script.html`）

| 圖類 | 物件 | 建立方式（舊版函式） | 重點參數 |
| --- | --- | --- | --- |
| 首圖 | 主標題 1／2 | `createInitialElements` 的 `fabric.Text` | 900、230／120px、`#000000`、origin left/top、`lineHeight 1.2` |
| 首圖 | 橘框最大賣點 | `createOrangeBoxGroup` | 700 54px 白字、`paddingX 35`、`boxH 80`、圓角 40、`#e66a19`、尾巴三角形頂點與位置照原式 |
| 首圖 | 四大賣點 | `fabric.Text`（`getFeaturesTextArray` 以「｜」串接非空項） | 700 40px、origin center/center、`lineHeight 1.2` |
| 首圖 | 台灣製造、志遠獨家、志遠嚴選 | `createStampObject` 的 `fabric.Image` | origin left/top；大小以 `actualWidth/actualHeight` 決定（`applyObjLayout`） |
| 規格圖 | 規格名稱、尺寸規格說明 | `createSpecElements` | 700、82／44px、`#111111`、origin center/center、`lineHeight 1.2／1.3` |
| 規格圖 | 適用情形或主要參數 | `createOrangeBoxGroupNoTail` | 700 42px 白字、`paddingX 30`、`boxH 66`、圓角 33、`#E05530`、無尾巴 |
| 規格圖 | 注意事項 | `createWarningNotesGroup` | `public/spec-warning.png` 高 34、間距 10、700 30px `#111111`，群組 origin center/center |
| 藝廊圖 | 主標題 1／2、副標題 1／2、備註 | `createGalleryElements` | 700 95px／500 46px／700 32px `#1A1A1A`；origin left/top |
| 藝廊圖 | 內文組 1～3 | `createGalleryContentGroup` | 標題膠囊 700 40px、`BOX_H 64`、`BOX_PAD_X 20`、`#cc4c24`；內文 700 32px、`GAP 16`、`ROW_GAP 6`；靠左／置中／靠右 |
| 藝廊圖 | 標章 1～4 | `fabric.Image` | 位置同 `applyGalleryHardcodedLayout.badge` |
| 自由創作 | 主標題、副標題、備註、內文組 | `free_makeTextObj`、`free_makeContentGrp` | 每種最多 3 個；初始位置與新增位置照 `free_initIfNeeded`、`addFreeObj`、`free_repositionContentGroups` |

- 預設座標：首圖 5 種版型與規格圖照 `applyHardcodedLayout`；藝廊圖照 `applyGalleryHardcodedLayout`；圖片照 `applyObjLayout`（`actualWidth/actualHeight` 換算 scale）。座標也記在 `tests/fixtures/gas-reference.json`。
- 套用順序照舊版 `getFallbackLayout`：我的排版 → 管理員預設排版（R2 `studio/manifest.json` 的 `layouts`）→ 程式內建（上表）。
- 文字更新照舊版：橘框、內文組、注意事項群組在文字改變時重建，保留原位置、縮放、角度、可見與對齊（`spec_updateTextElements`、`gallery_rebuildContentGroup`）。
- 字數上限照舊版 `limitWidthInput`（全形 2、半形 1）：橘框最大賣點 30、每個賣點 10。中文輸入法選字確定時也要套用（沿用 V0.2.0 Build 1 的 `compositionend` 做法）。

### 5.3 空白欄位與 placeholder

- 欄位值空白時，畫布物件顯示範例字（舊版預設輸入值，與 `gas-reference.json` 的 `texts` 相同），`opacity 0.3`。
- 四大賣點：全部空白時顯示四個範例字（淡色）；有任一格有字時，只串接有字的格子（同舊版），不淡色。
- 內文組：標題與三行都空白時整組淡色範例；有任一行有字時照舊版（空白行以 `' '` 佔位），不淡色。
- 輸出（下載、縮圖、批次、我的排版縮圖）前，把淡色範例物件設為不可見，輸出後恢復。

### 5.4 商品照與背景

- 「＋ 商品照」：`accept="image/png,image/jpeg"`，可多選；也可把多個檔案拖到畫布。每張照舊版 `handleProductUpload`：裁掉透明邊（`trimTransparentEdges`）、等比縮放到最長邊 650、置中、送到最底層（`sendToBack`）、選取。
- 畫布底列縮圖列：每張商品照一個 32px 縮圖，點選即選取該物件；最後一格「＋」。
- 陰影照舊版：預設 模糊 20、X 5、Y 8、不透明 40%；面板用滑桿＋數字。
- 「背景」對話框：五張同尺寸卡片（空白、公司預設、我的背景 1～3），點卡片套用；上傳／更換／刪除用按鈕，不顯示原生檔案選擇框文字。藝廊圖版型 N 預設背景 N。

### 5.5 物件工具列

- 選取物件時，在物件外框上方顯示 HTML 浮動工具列（隨移動、縮放、旋轉更新位置）：置中（水平置中）、上移一層、下移一層、陰影（商品照）、靠左／置中／靠右（內文組）、顏色（自由創作文字與內文組，色票＋色碼，同舊版 `colorPanel`）、重設（回預設位置，同舊版 `resetObjectHandler`）、刪除（商品照與自由創作物件）。
- 方向鍵移動 2px、Shift＋方向鍵 10px（同舊版）；Delete 刪除可刪的物件；Ctrl＋Z／Ctrl＋Y（或 Ctrl＋Shift＋Z）。

### 5.6 避開蝦皮廣告條／折扣標（首圖）

- 「版型」區下方兩個勾選：「避開蝦皮下方廣告條」「避開右上折扣標」。
- 區域（1080 畫布，`gas-reference.json` 的 `zones`）：廣告條 x 0～1000、y 940～1080；折扣標 x 860～1080、y 0～100。
- 勾選時畫布以紅色虛線框標示並寫「蝦皮廣告條（不會輸出）」「折扣標」：用不參與選取、不輸出的覆蓋層（例如 `after:render` 畫在上層，或 HTML 覆蓋）。
- 物件不得進入區域：`object:moving`、`object:scaling`、`object:rotating` 時以 `getBoundingRect()` 檢查，進入時把物件推回邊界外（廣告條往上；折扣標往左或往下，取位移較小者），縮放與旋轉回到前一個有效狀態。方向鍵移動同樣檢查。勾選的當下，已在區域內的物件依同規則推出。
- 位置調整：
  - 勾選「避開蝦皮下方廣告條」：四大賣點 `top` 改為 **899**（其餘屬性不變）；取消勾選回到排版原值。
  - 勾選「避開右上折扣標」：台灣製造標章改為 x 916、y 105、寬 114、高 219（`gas-reference.json` 的 `images["logo+avoidDiscountTag"]`）；取消勾選回到排版原值。
- 兩個勾選存進我的排版，套用時恢復。

### 5.7 我的排版、下載、批次、備份

- 我的排版：每版型 4 格，存 `{left, top, scaleX, scaleY, angle}`（每個版面物件）＋勾選與選項（台灣製造、志遠標章、藝廊標章、內文組顯示／對齊／顏色、兩個避開勾選）＋名稱（15 字）＋縮圖＋時間。不存文字與商品照。舊版與 R2 `studio/manifest.json`、`personal.zip` 的排版（`migrate.py` 產生的 `x/y/scaleX/scaleY/rotation/width/height`）讀入時轉成上述格式。
- 下載：對話框照設計稿（格式 JPG／PNG、平台勾選卡、檔名）。輸出照舊版 `executeDownload`：取消選取、`toDataURL({ multiplier: 平台寬 / 1080 })`，JPG 品質 0.95。檔名照舊版：`首圖-{主標題}[-{第二行}]-{平台}`、`規格圖-{規格名稱}`、`藝廊圖-{主標題第一行}`、`自由創作-{日期}`，未填為「未命名」。一個平台直接下載；多個平台打包 ZIP。
- 批次出圖：匯入格式不變；每列用 `fabric.StaticCanvas` 依同一套建立方式輸出。
- 平台尺寸：沿用 `public/platforms.json`。

### 5.8 對話框與外框

- 對話框結構照 CYPriceDesk：`<dialog>` ＋ `.dialog-surface`（標題列＋×、內容、底部動作列；取消在左、主要動作在右）；點背景不關閉，Esc 關閉。
- 確認：「重設為預設排版？」（重設排版）、覆蓋存檔（覆蓋存檔）、刪除排版（刪除排版）、刪除背景（刪除背景）、匯入備份（匯入並重新載入）。錯誤：說明原因與怎麼做，按鈕「知道了」。
- 頂端列右側個人選單照 CYPriceDesk `account-trigger`／`account-popover`：頭像首字、姓名、權限（`/api/me` 的 `workspaceRole`：SUPER_ADMIN 超級管理員、ADMIN 管理員、USER 一般使用者），選單只有「登出」。
- 拿掉頁首下方的狀態列與操作說明；載入中用單一轉圈＋「載入中…」。

### 5.9 與舊版比對（CI）

- 新增 `scripts/check-reference.cjs`（Playwright）：用本專案的 `compose.js`，以 placeholder 範例字（不淡色）建立每個版型的預設版面，逐一量測每個元素的 `getBoundingRect(true, true)` 與單獨畫出的字跡範圍（alpha > 127），與 `tests/fixtures/gas-reference.json` 比對，任一數值差距 > 1px 即失敗，失敗時列出版型、元素與差距。涵蓋 `elements` 的全部 12 組（首圖 5 種 × 是否避開廣告條、規格圖、藝廊圖），以及 `images` 中的圖片位置（用佔位圖片）。
- 加入 `cyimagestudio-check.yml`，在既有 smoke 之後執行。

## 6. 驗收清單

- [x] `check-reference.cjs` 全部通過（12 組元素＋圖片位置，差距 ≤ 1px）。
- [x] 首圖：四種版型切換、志遠標章停用狀態、台灣製造勾選；主標題第二格在一行版型停用；字數上限與中文輸入法。
- [x] 規格圖：無版型選擇；注意事項勾選與警告圖示。
- [x] 藝廊圖：版型 1～4 位置相同、預設背景 N；標章單選；內文組頁籤（顯示、隱藏標籤、對齊）。
- [x] 自由創作：新增／移除四種物件（每種最多 3 個）、顏色、對齊。
- [x] 空白欄位：預覽淡色範例字；下載與批次輸出不含範例字。
- [x] 商品照：多選與多檔拖入、透明邊裁切、縮圖列選取、陰影、圖層前後、刪除。
- [x] 避開區域：紅框顯示且不輸出；拖曳、縮放、旋轉、方向鍵都進不去；四大賣點移到 899、台灣製造標章縮放位置正確；存進我的排版並可恢復。
- [x] 對話框：全程無 `alert`／`confirm`／`prompt`（`grep` 檢查）；背景、下載、我的排版、確認、錯誤照設計稿。
- [x] 個人選單與登出。
- [x] 我的排版：存、讀、覆蓋、刪除；V0.2.0 與 `migrate.py` 格式的排版可讀入。
- [x] 備份與還原：不含作品；可還原 V0.2.0 的備份。
- [x] 下載檔名、平台尺寸、單張與 ZIP。
- [x] 1440×900 桌面四種圖類內容面板不需捲動；390px 手機版可操作。
- [x] `node --test tests/*.test.js`、smoke、比對、Worker dry-run、公開封裝掃描在 PR CI 通過。
- [x] `VERSION` 0.3.0、`BUILD` 0、`CHANGELOG.md`、`README.md`、`TODO.md` 已更新。

## 7. 實機驗證要求

使用者合併、部署後（R2 已有 `studio/` 正式素材）：

1. 首圖用正式標章與底圖，逐版型和舊版 GAS 的同一組文字並排比對，確認位置一致。
2. 勾選兩個避開項目後下載，上架蝦皮確認廣告條與折扣標沒有蓋到內容。
3. 用注音輸入法輸入各欄位。

## 8. 完成報告（執行者填）

2026-12-16 · V0.3.0 Build 0 · [PR #709](https://github.com/simonliu1118-byte/CYapps/pull/709)

- 基線為已合入 #708 的分支提交 `157b2920`。保留既有登入、R2、平台尺寸與部署設定。未合併至 main、未部署、未操作雲端資源。
- 依設計稿重做四類面板與對話框。預覽、單張下載及批次共用 Fabric.js 5.3.0。首圖支援雙避開區，規格圖只保留模式 1，藝廊依版型對應背景，自由創作各類最多三件。商品照可多選、拖入及分別調整。
- 個人排版及背景按帳號存放在瀏覽器。升級至 IndexedDB 2 會清除舊作品與商品照，上線前須通知使用者先下載成品。舊 ZIP 可匯入排版與背景，忽略作品與商品照。
- [CI 驗證](https://github.com/simonliu1118-byte/CYapps/actions/runs/49710038459) 通過。Node 15 項、Python 轉檔 2 項、Playwright 操作及輸出尺寸、12 組 GAS 物件外框與字跡及圖片位置（各項差距 ≤ 1 px）、公開封裝掃描與 Worker dry-run 均通過。治理檢查通過。public/*.js 未找到原生 alert、confirm、prompt 呼叫。
- [桌面、手機與對話框截圖](https://github.com/simonliu1118-byte/CYapps/actions/runs/49710038459/artifacts/16958797997) 使用模擬身分及佔位素材，Actions 保存三天。首輪檢出藝廊多出 91 px，桌面改用並排輸入格後四類預設面板在 1440×900 皆無須捲動。
- 複驗避開區域時可解鎖首圖，勾選兩項，分別用拖曳、角落縮放、旋轉把手與方向鍵靠近紅框，確認不重疊。下載檔不得含紅框或範例字。實際登入登出、正式 R2 素材、蝦皮上架及實機注音留待第 7 節。尚待 Claude Code 審查與 Simon 核准。

## 完成報告 · V0.3.0 Build 1

2026-12-16 · [PR #709](https://github.com/simonliu1118-byte/CYapps/pull/709) · 返修提交 `bbdeb396` · VERSION 維持 0.3.0，BUILD 改為 1。

1. **首圖避開設定**　`public/app.js` 的 `preserve()` 在同類版型切換及重設時，比對新舊勾選並用 `toggleZone()` 套用差異。重設提示明列保留文字、商品照與避開設定。「套用我的排版」則使用存檔選項。Chrome 勾選兩項後切換至「兩行 大＋小」、重設、再切回一行，逐次確認勾選及紅框仍在，四大賣點 top = 899，台灣製造佔位標章 left = 916、top = 105。取消兩項後套用存檔也恢復相同結果。
2. **最大賣點計數**　`public/model.js` 的限寬和計數共用同一字寬規則。`public/fields.js` 初次顯示與編輯時均顯示已用寬度／30，全形 2、半形 1。測試「甲a」顯示 3／30，31 個半形字截為 30 個，16 個全形字截為 15 個，兩種滿額情形均顯示 30／30。
3. **拖曳提示**　`public/app.js` 僅在首圖、規格圖沒有照片時顯示提示，藝廊與自由創作仍可拖入照片。`scripts/smoke.cjs` 驗證四個分頁的提示顯示狀態。

[PR CI](https://github.com/simonliu1118-byte/CYapps/actions/runs/49711580904) 與治理檢查通過。Node 15 項、Python 2 項、Chrome 操作和尺寸檢查、GAS 12 組與圖片位置比對（≤ 1 px）、公開封裝掃描、Worker dry-run 全數通過。[佔位截圖](https://github.com/simonliu1118-byte/CYapps/actions/runs/49711580904/artifacts/16959252620) 保留三天。未改繪圖基準或容差，未合併、部署或異動 R2。請 Claude Code 依下方兩項必修及一項建議複審。

## 9. 審查紀錄（審查者填）

### V0.3.0（2026-12-16，Claude）

- 結論：**需修正，返修為 V0.3.0 Build 1**（`BUILD` 改 1，`VERSION` 不變）。審查 PR #709 head `fec61d24` 對 `157b2920` 的全部差異；PR CI 通過；本機 Node 15/15、`check-reference.cjs` 通過。
- 確認符合工單、不要改動的部分：
  - **成品與舊版一致**：審查者另用舊版 `script.html` 繪製函式＋fabric.js 畫出首圖 5 種版型與規格圖的整張預設版面，與本版 `compose.js` 的 `output()` 逐像素比對，**5 張完全相同（差異 0 像素）**。`check-reference.cjs` 確實逐元素比對 `gas-reference.json`（外框與字跡，容差 1px），沒有放寬。
  - `compose.js`／`model.js` 的物件建立方式與座標逐項對照舊版：橘框（留白 35、高 80、尾巴）、規格參數框（30、66）、警告圖示（高 34、間距 10）、藝廊內文組（膠囊 64、行距 45）、藝廊 4 版型共用位置與預設背景、自由創作初始與排列位置，皆一致。
  - fabric.js 固定 5.3.0、核對大小與 SHA-256、同源提供；`public/*.js` 無原生 `alert`／`confirm`／`prompt`；中文輸入法（`compositionend`）、placeholder 只在預覽淡色顯示、輸出不含；多張商品照、紅框不輸出、拖曳／縮放／旋轉／方向鍵不能進入區域；個人選單；手機版。

#### 必須修正

1. **切換版型或重設排版會清掉兩個「避開」勾選**（`app.js` `switchMode`、`$('reset').onclick`）。新版面由 `scene()` 建立，`ad`／`discount` 一律回到 false，紅框與位置調整也跟著消失，畫面沒有任何提示。實測：勾選兩項 → 點「兩行 大＋小」→ 兩項都變成未勾選；「重設為預設排版」同樣。避開區域是依上架平台決定的設定，使用者不會預期換版型就失效。
   - 修法：首圖內切換版型、重設預設排版時，沿用目前的 `ad`／`discount`，對新版面呼叫 `toggleZone` 套用（`preserve()` 是適合的位置）。只有「套用我的排版」依存檔內容恢復。重設對話框的說明改為「保留文字、商品照與避開設定」。
   - 驗收：`smoke.cjs` 加一段：勾選兩項 → 切換到另一種版型 → 兩項仍勾選、四大賣點 top 為 899、台灣製造標章位於 916／105；再重設排版後仍相同。
2. **橘框最大賣點的字數計數單位錯誤**（`fields.js` 第 23、56 行）。上限是寬度 30（全形 2、半形 1），計數卻用 `value.length`：輸入 30 個半形字顯示「30／15」，看起來像超過。改為以寬度計（全形 1、半形 0.5，或直接顯示「寬度／30」，二擇一並在完成報告說明）。

#### 建議（不需返修，執行者可一併處理）

- 「拖入商品照」虛線提示框固定在畫布中央，藝廊圖時會蓋在內文組 2 上（模擬截圖可見）。可改成只在首圖、規格圖顯示，或縮小置於不壓字的位置。

#### 其他記錄

- `store.js` 升級至 IndexedDB 2 會刪除 V0.2.0 的作品與商品照（工單第 2.9 項），我的排版與個人背景保留。部署 V0.3.0 前，請使用者先通知同仁把需要的成品下載。
- 本機用 Chromium 精簡版跑 `smoke.cjs` 時，單張下載檔名變成 `download`（該瀏覽器忽略 `<a download>` 對 data URL 的檔名）；CI 用正式版 Chrome 通過，屬環境差異，不需修改。

#### 返修交付

- 只改上列 1、2 項（建議項可選），`BUILD` 改 1，`CHANGELOG.md` 記 V0.3.0 Build 1。
- 在「審查紀錄」之前新增「## 完成報告 · V0.3.0 Build 1」，逐項說明修改位置與驗證結果；推送到同一分支，PR #709 CI 通過後交 Claude 複審。仍然不合併、不部署、不動 R2。

### V0.3.0 Build 1（2026-12-16，Claude）

- 結論：**通過**（待 Simon 同意合併）。審查 `bdffbafb..1ba14ddf`，只改了上次列出的 2 項必修與 1 項建議；PR #709 head `1ba14ddf` 的 CYImageStudio Check 與 Governance Check 通過；本機 Node 15/15、`check-reference.cjs` 通過。
- 逐項確認：
  1. 避開勾選：`preserve()` 在首圖切換版型與重設時，以 `toggleZone()` 套用目前的勾選；「套用我的排版」以 `keepZones:false` 依存檔恢復。審查者另以自己的腳本實測：勾選兩項 → 切換「兩行 大＋小」→ 重設排版 → 切到規格圖再回首圖，四個時點兩項皆仍勾選。`smoke.cjs` 也檢查四大賣點 top 899、台灣製造標章 916／105。
  2. 字數計數：`inputWidth()` 與 `limit()` 共用同一字寬規則（全形 2、半形 1），計數顯示「已用寬度／30」。實測 31 個半形字截為 30、顯示 30／30；「甲a」顯示 3／30。
  3. （建議）「拖入商品照」提示只在首圖、規格圖顯示，藝廊與自由創作不再壓到文字。
- 成品比對再確認：返修後首圖 5 種版型與規格圖整張輸出，與舊版程式畫出的版面逐像素比對，差異仍為 0。
- 上線提醒：
  - 部署 V0.3.0 前通知同仁下載需要的成品（V0.2.0 的作品與商品照會在升級時刪除）。
  - `BUILD` 為 1；正式發布前依 `REPOSITORY_RULES.md` §6 由 Simon 決定版本身分。
