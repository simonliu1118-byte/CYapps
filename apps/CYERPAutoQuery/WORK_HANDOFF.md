# CYERPAutoQuery Work Handoff

> 更新：2026-12-27。目前正式版 **V1.4.9**（tag `cyerp-auto-query-v1.4.9`，2026-12-27 發行），`VERSION` 為 V1.4.10（應付帳款，待發行）；較舊的 Release 由使用者手動刪除，各版內容在 `CHANGELOG.md`。本文件只描述現況與待辦；規則以根 `REPOSITORY_RULES.md`、`REPO_POLICY.md` 與本專案 `PROJECT_RULES.md` 為準（治理 2.3.69 起含 `OFFICIAL_DOWNLOAD` 例外，2.3.80 起含 `CUSTOMER_SYNC` 的客戶代號條件，2.3.81 起含 `SUPPLIER_SYNC` 的廠商代號條件）。之後的修改依規則升 Z 或 Build；使用者指示轉交 GPT 時依 `REPOSITORY_RULES.md` §11.4 與 `docs/work-orders/README.md`（2.11.0 起禁止多餘的測試與防護）。

## 現況

- SMART ERP 唯讀查詢工具，本機視窗與 CY Web Agent 共用同一條查詢流程（`MainForm.ExecuteQueryAsync` → `ItemQueryService`），不另寫第二套。
- 部署在公司伺服器（Windows 工作階段 1），作為 CY Web 的查詢 Agent；開機自動啟動、ERP 沒開時自動開啟並登入，閒置自動關閉。
- CY Web 端（chihyuan-web，2026-12-10 約 V0.33.x）：ERP 查詢頁（商品、客戶、供應商、進貨輔助、未收款）、排程佇列、ERP 關閉／暫停、庫存盤點、商品主檔同步（全量 ITEM_SYNC 分頁＋凌晨庫別輪替逐筆 ITEM_NO）；協定見該 repo `docs/architecture/ERP_ITEM_QUERY_BRIDGE_CONTRACT.md`。本程式只依 claim 回應的 `control.holdUntil` 決定暫停期間不開 ERP，暫停中排隊的工作由 CY Web 在暫停結束後才派發。
- 自動更新只認本專案正式 Release，伺服器已多次自動更新成功（最近到 V1.4.2，2026-12-09 LOG）。

## 近期版本（細節見 `CHANGELOG.md`）

- **V1.3.0～V1.3.1 庫存盤點**（[WO-1.3.0](docs/work-orders/WO-1.3.0.md)）：GPT 實作、Claude 依截圖 104–115 重寫 Win32 點選（審查見 `docs/handoff/CYERPAutoQuery-WO-1.3.0-CLAUDE-REVIEW.md` §9）。V1.3.1 修 INVR11 開兩次與「欄位資訊」連點造成報表程式 Access violation。**還沒有完整的實機寫回紀錄**；第一次寫回請用測試底稿。
- **V1.3.2 進貨輔助依單位分開**：RESTOCK 改以「品號＋單位」分組，另帶 `stockUnit`（使用者 2026-12-07）。
- **V1.4.0～V1.4.2 商品主檔同步**：新增 `ITEM_SYNC`（codes 1～100 個，或 codeFrom／codeTo 範圍）。ITEM_NO 與 ITEM_SYNC 共用單頭 52 欄、庫別 10 欄。「轉出全部」受「總資料筆數限制」500 筆限制（使用者匯出檔 2026-12-09），所以範圍查詢一頁對應 ERP 一批，滿 500 就 `truncated`，由網站接續。2026-12-09 全量 8 頁成功。
- **V1.4.3 庫別輪替修正**（2026-12-10 LOG）：INVQ01「沒有任何符合的資料」改為按 OK、當作沒有批號（原本視窗沒關，後面 161 筆全被擋住）；LOG 每天換新檔。
- **V1.4.4**（2026-12-11 LOG）：沒有庫別的品號，ERP 不顯示「單身」匯出頁籤（頁籤視窗還在），現在點不出來就只匯出單頭，庫別為空，正常完成（12/11 輪替有 61 筆因此失敗）；LOG 自動刪除 14 天前的檔案。
- **V1.4.5**：狀態列「檢查更新」，立即檢查新版（使用者 2026-12-11；CYERPAutoInput、CYINVOICE 下個版本也要加，已轉告各自的對話）。
- **V1.4.6 官方檔案代下載**（使用者 2026-12-12；已發行。使用者先用公司電腦的瀏覽器確認能從 info.nhi.gov.tw 下載 CSV；PROJECT_RULES 例外見治理 2.3.69，[PR #676](https://github.com/simonliu1118-byte/CYapps/pull/676)；增加白名單主機必須經使用者同意）：健保署只接受台灣 IP，CY Web 從海外連不上，所以由本程式代為下載健保保費表 CSV，原始位元組回傳（類型 `OFFICIAL_DOWNLOAD`）。不碰 ERP；https，主機白名單寫死（info.nhi.gov.tw、www.nhi.gov.tw）；細節見 README「官方檔案代下載」。CY Web 端文件同步註明。
- **V1.4.7**：代下載白名單新增 `laws.mol.gov.tw`（勞動部法規，CY Web 人事法規監看；使用者 2026-12-14 同意，治理 2.3.74）。使用者已用公司電腦的瀏覽器確認兩個網址都打得開，2026-12-14 發行。
- **V1.4.8 客戶主檔同步**（使用者 2026-12-27，治理 2.3.80）：新增 `CUSTOMER_SYNC`，COPI01 進階設定貼客戶代號範圍或代號清單，資料瀏覽「轉出全部」，103 欄依欄名對應（欄位表與 CY Web `shared/customer-erp-sync.ts` 一起改）；分頁同 ITEM_SYNC。2026-12-27 第一次全量 587 個客戶成功。
- **V1.4.9 供應廠商主檔同步**（使用者 2026-12-27，治理 2.3.81）：新增 `SUPPLIER_SYNC`，PURI01 同樣流程，57 欄依欄名對應（欄位表與 CY Web `shared/supplier-erp-sync.ts` 一起改）。**尚無實機紀錄**。
- **V1.4.10 應付帳款**（使用者 2026-12-30，治理 2.3.82）：新增 `PAYABLE`，ACPR12 不填條件直接按「即時報表」，解析在 `PayableQuery.cs`。已用使用者的匯出檔核對張數與合計。**尚無實機紀錄**。

## 待辦

- （已於 V1.4.4 完成：LOG 自動刪除 14 天前的檔案。）

## 功能與實機紀錄（2026-10-28 整理）

| 功能 | ERP 作業 | CY Web 類型 | 實機紀錄 |
|---|---|---|---|
| 品號查詢 | INVI02 | `ITEM_NO` | 伺服器正常（2026-10-28：A00124、C00154） |
| 品名查詢 | INVI02 進階設定 | `ITEM_NAME` | 已實機：「針灸針」轉出 81 筆（V0.3.0 Build 8） |
| 批號／歷史異動 | INVQ01 | `ITEM_NO`（`includeHistory`） | 伺服器正常（2026-10-28：A00124 批號 3 筆） |
| 客戶資料 | COPI01 | `CUSTOMER_NO`／`CUSTOMER_NAME` | AC0007 正常；AC0001 曾在 V1.2.0 找 Ribbon「Excel」時 OCR 失敗，V1.2.1 修正（待觀察） |
| 供應廠商資料 | PURI01 | `SUPPLIER_NO`／`SUPPLIER_NAME` | 伺服器正常（2026-10-28：B0003） |
| 銷貨銷退單 | COPR15／COPR16 | `SALES` | 使用者 2026-10-28 確認正常 |
| 單筆銷貨／銷退單 | COPR15／COPR16 | `ORDER` | 文件無實機紀錄 |
| 進貨退貨單 | PURR18／PURR22 | `PURCHASES` | 使用者 2026-10-28 確認正常 |
| 未收款 | ACRR18 | `RECEIVABLE` | 伺服器正常（2026-10-28：全部客戶 131 張結帳單） |
| 應付帳款 | ACPR12 | `PAYABLE` | 尚無實機紀錄（V1.4.10） |
| 進貨輔助 | COPR15／COPR16＋INVI02 批次 | `RESTOCK` | 伺服器正常（2026-10-28：2 天 217 個品號，約 2 分 15 秒）；V1.3.2 依單位分開後待觀察 |
| 商品主檔同步（全量） | INVI02 資料瀏覽轉出全部 | `ITEM_SYNC` | V1.4.2 全量 8 頁成功（2026-12-09 台北 02:30～02:47） |
| 客戶主檔同步 | COPI01 資料瀏覽轉出全部 | `CUSTOMER_SYNC` | 2026-12-27 全量 587 個客戶成功（V1.4.8） |
| 供應廠商主檔同步 | PURI01 資料瀏覽轉出全部 | `SUPPLIER_SYNC` | 尚無實機紀錄（V1.4.9） |
| 庫別輪替（逐筆） | INVI02＋INVQ01 | `ITEM_NO` | 平均約 7.3 秒／筆；沒有批號（V1.4.3）、沒有庫別（V1.4.4）的品號已修正，待下次輪替確認 |
| 官方檔案代下載 | 不使用 ERP（健保署 https） | `OFFICIAL_DOWNLOAD` | 公司電腦瀏覽器可下載（使用者 2026-12-12）；程式待 CY Web V0.33.20 上線後手動派第一筆驗證 |
| 庫存盤點 | INVR11、INVI14、INVI06 | `STOCKTAKE_SYNC`／`STOCKTAKE_WRITE` | 讀取曾跑到「欄位資訊」（V1.3.0 卡住，V1.3.1 修正）；寫回未實測 |
| 自動登入、閒置關閉 | ERP 登入畫面 | — | 自動登入正常；作業閒置 10 分鐘關閉正常（2026-10-28 LOG） |
| CY Web 關閉／暫停 | — | claim `control` | 立即關閉、關閉 15 分鐘正常（使用者 2026-10-28）；強制關閉未遇到 |
| 自動更新 | GitHub Release | — | V1.1.0 Build 3 → V1.2.0 正常（2026-10-28 LOG） |

「文件無實機紀錄」不代表失敗，只是沒有留下結果；使用者確認後更新本表。

## 待實機確認

- V1.4.4：庫別輪替時，沒有庫別的品號回傳 `warehouses=[]`（LOG `no export tab=單身`）、沒有批號的品號 LOG `invq01: no data`。
- V1.4.5：狀態列「檢查更新」（LOG `update: check now clicked`）。
- V1.4.6：官方檔案代下載（LOG `download: url=… status=… bytes=… sha256=…`）。
- V1.4.8：客戶主檔同步（LOG `customer sync page from=… rows=… items=… limit=… more=…`）。
- V1.4.9：供應廠商主檔同步（LOG `supplier sync page from=… rows=… items=… limit=… more=…`）。
- V1.4.10：應付帳款（LOG `payable: bills=… ms=…`；三個頁籤沿用 ACRR18 的位置，點不到時看 LOG）。
- 庫存盤點：INVR11 讀取（「欄位資訊」N→Y）、INVI14 單筆寫入、INVI06 新增批號與確認。
- V1.2.1：COPI01 找 Ribbon「Excel」，LOG 應為 `clicked Excel in group=Excel`；若仍出現 `whole Ribbon OCR failed`，看之後的逐群組結果。
- ERP 人數已滿（LOG `ERP 人數已滿`）、強制關閉 ERP（LOG `ERP window owner`／`ERP process closed`）、閒置登出授權訊息（LOG `licence`）：遇到時對照 LOG，不刻意製造。
- 單筆銷貨／銷退單（`ORDER`，未收款憑證另開視窗）。
- 進貨輔助條件框實際字數上限（LOG `condition box limit=`）。
- 無人值守電腦（OpenOffice）上 ERP 轉出是否正常；Icon 在檔案總管／工作列的顯示。

## 程式結構

- **查詢流程 owner**：`ItemQueryService`（品號、品名、INVQ01、建立作業共用流程）；`.Sales`（COPR15／COPR16、單筆單據）、`.Purchases`（PURR18／PURR22）、`.Receivables`（ACRR18、ACPR12）、`.Restock`（進貨輔助）、`.Stocktake`／`.StocktakeWrite`（庫存盤點 INVR11／INVI14／INVI06）、`ItemQueryService.SyncItemsAsync`（商品主檔同步）、`.Login`（自動登入、閒置關閉、無回應重開）。
- **純規則／解析（有單元測試）**：`Invi02Layout`（含 `ItemCodeRules`、`TabStrip`）、`Invq01Layout`、`ItemNameSearch`（含 `ItemCodeConditions`）、`PartyQuery`（COPI01／PURI01）、`SalesOrderQuery`、`PurchaseQuery`、`ReceivableQuery`、`RestockQuery`、`StocktakeQuery`／`StocktakeExecution`（盤點）、`ErpReport`、`ErpForm`、`ItemQueryModels`、`ItemFieldCatalog`（唯一欄位清單，也是 Web 白名單）、`XlsxReader`、`UpdateCheck`。
- **CY Web Agent**：`ErpAgentProtocol`（查詢類型、回報格式）、`ErpAgent`（claim／complete／progress 迴圈）、`ErpAgentSettings`／`ErpAgentSettingsForm`（DPAPI Token）。
- **設定與更新**：`ErpLoginSettings`／`ErpLoginSettingsForm`、`StartupRegistration`、`AppUpdater`、`UpdateVisuals`、`MainForm.Update`、`AppVersionInfo`。
- **畫面**：`MainForm`（`.Erp`、`.Purchases`、`.Update`）、`OrderDetailForm`（未收款憑證另開視窗）。
- **由 CYERPAutoInput 複製（日後抽共用庫）**：`Win32Automation`、`NativeMethods`、`VisionServices`、`OcrWordFinder`、`OcrTextNormalizer`、`AutomationSession`、`PhysicalMouseLock`、`CyVisualControls`、`CyVisualTheme`、`UpdateVisuals`／`MainForm.Update`（兩支程式同一套更新顯示）。
- **官方檔案代下載**：`OfficialDownload`（白名單、重新導向、大小上限），由 `ErpAgent` 直接執行，不經 `ItemQueryService`。
- **檔案**：`ExportFiles`（TEMP 路徑、等待寫完、讀取、刪除、啟動清理）、`AppLogger`。
- **測試**：`tests/CYERPAutoQuery.Tests`（純邏輯，任何 OS 可跑）；`LiveCyWebTests` 為 opt-in（需 `CYQ_LIVE_BASE`／`CYQ_LIVE_TOKEN`）。

## 已知 ERP 行為（使用者提供）

- 伺服器（使用者 2026-10-26～27）：MainMenu 在 `D:\iSmartERPX64\C_dsbin\`（工作階段 1）；品號、銷貨單、進貨單都開在 `S_dsbin\SMCOPIS01S.exe`；另有 SMDispatcher、SMCounterS、AUC 等 ERP 關著也在跑的服務（強制重開不碰）。伺服器有 AnyDesk，剪貼簿會被遠端桌面同步換掉，所以輸入以直接寫入欄位為主。報表「匯出成功」的檔案存在桌面。

- 查詢快捷鍵 F6，開啟「設定查詢條件」；視窗會記住上次使用的頁籤（一般選項／進階設定）。
- 已在一般選項時點一般選項不會有反應（正常）。
- 查無品號：按確定後 ERP 轉到「資料瀏覽」，清單與表頭都是空的（不跳訊息框）。查到時同樣停在資料瀏覽。
- 最大化後頁籤座標經使用者截圖驗證（2026-10-16，1919 寬）：頁籤中心 = 頁籤控制項左緣 +56 +79i。
- 只有品號用一般選項查；其他條件要用進階設定：先「清除」舊條件，再選欄位、條件、輸入值後按「加入」。要用哪些條件之後決定。
- 一般選項條件順序：`<`、`<=`、`=`、`>=`、`>`、`%like%`、`like%`、`%like`。進階設定條件順序不同：`=`、`>=`、`<=`、`>`、`<`、`<>`、`%like%`、`like%`、`%like`。
- 轉出 Excel：Ribbon「Excel」下拉 →「轉出至 Excel」／「轉出全部符合查詢條件的資料」，無快捷鍵。匯出設定視窗標題與 INVI02 相同；檔案格式下拉、儲存檔案（黃色欄位）、單頭／單身欄位勾選（「儲存設定」會記住），確定要用滑鼠點。完成後跳「檢視Excel資料?」Yes／No，Yes 會開檔。
- 在「資料瀏覽」頁籤轉出不含單身（庫別）；其他頁籤轉出含單身，統一用「基本資料1」。
- 匯出檔由 ERP 自行產生（xlsx 內無 docProps，非 Excel 存檔），推測不需要安裝 Excel；無人值守電腦將裝 OpenOffice，需實機確認匯出正常。
- INVQ01（使用者截圖 2026-10-16）：從 INVI02「串查」→「庫存狀況查詢作業」開啟，已帶出該品號。下方頁籤：查各庫庫存量、查庫存可用量、查未來異動量、查歷史異動、查各批庫存量、查批號異動、暫出/入狀況查詢、品號廠商價格查詢、查詢結果；寬度隨文字（中心距頁籤控制項左緣 59、148、237、320、403、486、578、689、778）。開始查詢後自動跳到「查詢結果」，標題由「庫存狀況查詢作業(INVQ01)[公司]」變成「庫存狀況查詢作業[公司]-查各批庫存量」。查歷史異動頁有選擇庫別、選擇日期起／迄、庫別性質。
- INVQ01 轉出檔：單一工作表「查詢資料」，第 3 列標題（部分帶空白），A～X 是品號資料（只有第一列有值），查各批庫存量從「批號」欄起、查歷史異動從「日期」欄起每列一筆；品號資料與明細都有「庫存數量」，以明細起始欄切開。
- INVI02 頁籤順序：基本資料1、基本資料2、採購生管1、採購生管2、售價、成本、標準包裝、屬性類別頁、產品圖示、資料瀏覽。

## INVQ01 歷史異動日期輸入（使用者確認，V0.3.0 Build 2～8）

- 起迄都有：點起日年份位置 → Home → 起日 `yyyyMMdd` → Enter（自動跳到迄日，不點）→ Home → 迄日 `yyyyMMdd`。
- 只有起日：點起日 → Home → `yyyyMMdd`。只有迄日：直接點迄日 → Home → `yyyyMMdd`。
- 兩個都沒填：本機查詢不動日期欄；CY Web 由 Worker 補齊起迄後傳入。
- Home：日期欄點過一次後會顯示「    /  /  」遮罩，點擊可能落在第二位以後（使用者 2026-10-16）。輸入後讀回，不符即停止、不按開始查詢。
- 實機慢點（V0.3.0 LOG）：整條 Ribbon OCR 約 2 秒、整窗頁籤 OCR 約 2.6 秒；Build 6～7 改為只讀按鈕所在群組（並記住群組）與頁籤先點座標。V1.2.1 起找不到記住的群組時先試同名群組，整條 Ribbon 只截到群組下緣。

## 產品規劃（使用者 2026-10-16）

- **短期**：在本機把查詢做好——決定要取用的欄位、基本介面。欄位一旦命名即為之後回傳 CYWEB 的資料契約，介面只是顯示它。
- **中期**：CYWEB 提供品號查詢介面，只有有權限的使用者可操作；CYWEB 送查詢請求給本程式，本程式查完回覆到 CYWEB 頁面。本機在內網，預定由本程式主動連出（輪詢或長連線）取得請求，不對外開埠；本程式需自己的裝置憑證（本機安全儲存，不進 source）；請求依序單筆處理。
- **長期**：與 CYERPAutoInput 結合成同一套自動化程式（抽共用庫、共用 ERP 操作鎖）。
- **分支：ERP 資料庫重整**：新資料庫重新編碼品號、品名等。需要以本程式查詢舊資料庫，把資料傳給另一台電腦上的 CYERPAutoInput 輸入新資料庫。待決事項：
  - 以 ERP 標題的公司／資料庫名稱限定只查舊資料庫（新舊名稱是否不同待確認）。
  - CYERPAutoInput 需新增 INVI02 新增品號的能力（目前只做 COPI08），屬寫入 ERP 的新功能，需另定安全規則。
  - 舊→新品號對照表的產生方式與存放位置。
  - 搬移需要的欄位範圍（可能比日常查詢多）。
  - 大量搬移的效率：畫面自動化每筆數秒且全程鎖滑鼠；一次性搬移可評估 ERP 的 Excel 匯出或唯讀查詢舊資料庫，畫面查詢留給日常單筆與補查（由使用者決定）。

## 後續工作

- 依「待實機確認」逐項補實機結果，更新上方功能表。
- CYERPAutoInput 尚未取用 `Local\Chihyuan.SmartErp.UiAutomation` 鎖；兩支程式同機使用時要真正互斥，需在 CYERPAutoInput 加上。
- 兩支程式穩定後抽出共用庫（Win32、OCR、滑鼠鎖、視覺主題、更新顯示），移除複製的程式碼。
- ERP 資料庫重整的搬移需求（見產品規劃）待使用者決定。
