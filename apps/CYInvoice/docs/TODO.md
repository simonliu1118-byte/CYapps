# CYInvoice 待辦與驗證

更新日期：2026-12-14（Asia/Taipei）。正式版 **V3.2.0**（2026-12-11 發行，[正式 Release](https://github.com/simonliu1118-byte/CYapps/releases/tag/cyinvoice-v3.2.0)）；原 Worker **Cloud 0.9.18**，正式 D1 schema 24（migration 0001～0024 已全部套用）。V3.0 起只支援 Local／CYID Cloud；本公司已使用 CYID，舊帳號已退役。版本歷史見 [CHANGELOG](../CHANGELOG.md)，部署與維護證據見 [MCP 交接](V3_2_C_CLOUDFLARE_MCP_HANDOFF.md)，流程契約見 [V3.2 計畫](V3_2_IMPLEMENTATION_PLAN.md)。

本檔只列尚未完成的事；已完成項目不留在此，歷史由 CHANGELOG 與 git 保存。

## 現行待辦

目前沒有進行中的工程。下一個工程版本為 V3.3（見下）。

- 維運核對：先前為部署建立的 temporary Workers Admin 權限是否已回收（需使用者在 Cloudflare 帳號確認）。

## 待真人驗收

- **V3.2.0 驗收**（正式版搭配 Cloud 0.9.18／schema 24）：雙 Windows 跨機協同（待辦／處理中／上傳問題 60 秒內一致、雙機發票作廢與折讓雙向互斥）、本機模式（LocalOnly）同一套分類與退回規則、125%／150% DPI。清單與範圍見 [V3.2 計畫 §6](V3_2_IMPLEMENTATION_PLAN.md#6-驗證與未完項)。光貿行為依公開 API 契約由合成／契約測試覆蓋，不做真光貿交易驗收。
- **公司卡同步**：單公司 App Key／MO 密碼整組同步（V3.2 計畫 §2.5）的雙機真人確認，可隨 V3.2.0 雙機驗收一起做。
- **早期版本遺留的單項畫面檢查**（低優先，可隨 V3.2.0 驗收順帶確認，沒問題即刪）：Local 全新首次設定（建立超管、密碼規則、復原碼、重啟；未完成前光貿連線 Tag 為灰色「連線中」）；一般使用者／管理員／超級管理員的建立、修改、停用、重設與權限邊界；MO店+ 未設定 Excel 密碼時先提示、不先開選檔；作廢確認開啟期間背景清單發票號碼保持隱藏；fresh-install 首次模式分流；High Contrast。
- **V3.0／V3.1 延期項目**：只在 [POST_RELEASE_ACCEPTANCE.md](POST_RELEASE_ACCEPTANCE.md) 補證據並勾選；[RC_TEST.md](RC_TEST.md) 僅作案例參考。

## V3.3

工作單：[WO-3.3.0](work-orders/WO-3.3.0.md)（2026-12-14 定案，待轉交 GPT）。工程版號為 V3.2.9 Build N，全部修正完成並驗收後才正式發行 V3.3.0（使用者 2026-12-15）。範圍：上傳問題分類與跨機顯示、結果不明由雲端查明並同號重開、自動訂單編號撞號換號、狀態列「檢查更新」。OrderID 防撞的「裝置代碼／雲端發號」方案不採用，改為工作單 §2.4；業務 Audit 查閱不在 V3.3。

- **跨機問題（2026-12-10 使用者定案；其中發票作廢已於 V3.2.0 完成）**：任一台產生的待辦／上傳問題於下次同步出現在所有電腦，任一台處理，處理時才驗證管理員帳密（無登入模型，主管只在處理時以員工編號＋密碼驗證）。需主管決定的業務中，折讓與發票作廢已雲端化並雙向互斥（V3.2）。**剩餘（2026-12-14 細化，見 WO-3.3.0 §2.1～2.3）**：開立結果不明上雲端、由 Cloud 查明並同號重開（原機關機也能結案）；同步比對失敗、無法唯一對應與正式環境光貿查無顯示「請回報程式維修」，修好後自動消除、不需手動標記；測試環境光貿查無忽略；開立結果不明與程式維修類跨機顯示；暫時性失敗與本機資料庫寫入失敗只在該機。V3.1 交付的手動回報 Work Item 不符需求且從未使用，已於 V3.2.0 移除。
- **自動訂單編號撞號換號**：維持 `M` 前綴；同步後預覽跳號；光貿以 3040171（OrderId 重複）拒絕時以被拒號碼 +1 自動再送並提示（WO-3.3.0 §2.4）。
- **狀態列「檢查更新」連結**（使用者 2026-12-11 經 CYERPAutoQuery 對話轉達）：狀態列版本標籤後加小連結，按下立即執行一次既有的定時更新檢查（沿用下載、提示、閒置更新流程，不另寫一套）；檢查或更新中不動作；已下載則提示「已下載，程式閒置時會自動更新」；沒有新版時顯示「目前已是最新版 Vx.y.z」；定時排程不變。CYERPAutoQuery、CYERPAutoInput 同步加入。

## 後續版本候選／保留需求

- **業務 Audit 查閱**（需求待與使用者釐清，不在 V3.3）：補齊 Employee、SUPER_ADMIN transfer 與維運事件的必要摘要，並讓 Audit 區分 CYID 外部 actor 與 Built-in 歷史、不靠員編猜同人；現有 Device pairing／invitation／join／revoke audit 不重做。
- **V4.0 多公司 Workspace（2026-10-23 使用者定案）**：同一 Workspace 支援多個正式開票統編／公司卡，明確排入 V4.0，不在任何 V3.x 版本實作；V3 只維持單一正式公司＋內建光貿測試環境。
  - 同一 Workspace 管理多個不同統編的正式公司／公司卡，先以共用現有人員與角色為基準；公司憑證、發票、折讓及待辦正確隔離。
  - 評估必要的 Company 識別、資料結構與舊資料相容，不在 V3 預先鋪設多公司架構；V3 單公司 Workspace 升級時自動建立第一個 Company。
  - 視實際需求再做 Employee ↔ Company scope、Device 預設 Company、公司切換 UI、跨公司角色／待辦／查詢／報表。
  - 長期方向見 [Cloud 長期路線圖](CLOUD_ROADMAP.md)。
- **酷澎樣本補齊**：未出貨／不同狀態、公司統編訂單、多商品訂單、數量大於 1、折扣／負數調整；取得樣本後補 parser、金額、防重與測試案例。
- **小型營運摘要**：今日／本月開票張數與金額、待處理工作數、同步異常數。
- **對外相容／自架**：Cloud API 穩定後撰寫 CYInvoice Self-hosted／Cloud Integration User Manual，定義部署需求、endpoint、schema、Device auth、Employee authorization、錯誤碼、版本、idempotency／reconciliation 語意；不得要求 CY ID 才能完成基本部署。非現役 V3 模式。
- **私有備份異機回復**：設計建議 age recipient encryption；待核准 recipient／獨立金鑰、備份位置、工具、RPO／RTO／retention 與真正異機 drill（現有 DPAPI 只證明原帳戶／機器本地回復）。人工維運回復：CYWEB／CYID／D1 故障先由各 owner 恢復服務，先保留目前 snapshot／新資料，核對 storage profile 與相容 Worker，遠端 restore 另以具體範圍批准；回復後舊 revoked Token／已用邀請不得倒退復活。設計見 [CLOUD_DISASTER_RECOVERY](CLOUD_DISASTER_RECOVERY.md)。
- **移除舊 Built-in Cloud 設定的相容／拒絕程式**：V3.0 已停用 Built-in Cloud，`IdentityProvider`、`MainForm`、`SettingsForm`、`LocalResetCoordinator` 等仍保留辨識舊設定並提示改用 CYID 的程式；使用者已決定不需相容舊版，可擇版清除。
- **Cloud Employee offline cache 完整性簽章**：未來可評估 server-signed snapshot 或等效完整性保護；沒有實際竄改事件、威脅模型提高或稽核需求時長期擱置。

## 明確不做

- 不另建第二套本機財務／稽核資料權威；原 SQLite 歷史與現有 log 診斷保留。
- 本機備份／還原：不做；CYInvoice 是中介層，官方資料以光貿為準。
- 發票 Excel／CSV 匯出：不做；需要時使用光貿網站。
- 管理員開機待辦提醒：不做；沒有持續登入，無法可靠知道開程式的人是管理員。
- 真光貿交易驗收：不做（2026-12-10 使用者決定，光貿視為可信供應商，以公開契約為準）。
