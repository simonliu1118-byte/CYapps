# CYInvoice V4.0 規劃

更新日期：2026-12-28（Asia/Taipei）。正式版 **V3.3.0**（2026-12-28 發行，[正式 Release](https://github.com/simonliu1118-byte/CYapps/releases/tag/cyinvoice-v3.3.0)）；原 Worker **Cloud 0.9.20**，正式 D1 schema 25（migration 0001～0025 已全部套用）。V3.0 起只支援 Local／CYID Cloud；本公司已使用 CYID，舊帳號已退役。版本歷史見 [CHANGELOG](../CHANGELOG.md)，部署與維護證據見 [MCP 交接](V3_2_C_CLOUDFLARE_MCP_HANDOFF.md)，流程契約見 [V3.2 計畫](V3_2_IMPLEMENTATION_PLAN.md) 與 [WO-3.3.0](work-orders/WO-3.3.0.md)。

V3.0～V3.3 原定範圍已全部完成並發行，沒有進行中或已排定的工程。本檔只保留 V4.0 內容，等未來有需求再啟動（使用者 2026-12-28）；原 `CLOUD_ROADMAP.md` 已併入本檔。真人驗收只在 [發行後待驗收](POST_RELEASE_ACCEPTANCE.md) 追蹤。

## V4.0：多公司 Workspace

使用者 2026-10-23 定案排入 V4.0，不在任何 V3.x 版本實作；真正出現不同統編公司（例如志遠台北、台中）的開票需求時才開工。

```text
Workspace：志遠
├─ Company：高雄（V3 現有公司）
├─ Company：台北
└─ Company：台中
```

- 同一 Workspace 管理多個正式開票統編／公司卡，共用現有人員與角色，超級管理員可維持同一位。
- 公司憑證、光貿設定、發票、折讓與待辦依公司正確隔離。
- 由 Company 承載統編、公司名稱、業務資料範圍與光貿身分；Workspace 是協作範圍，Workspace ID 不等於統編。
- V3 升級時自動建立第一個 Company，既有資料全部歸入，不需人工逐筆判斷。V3 不預先鋪設多公司架構。
- 最低目標是「各公司內部多機協同」。員工的公司範圍、裝置預設公司、公司切換畫面、跨公司權限／待辦／查詢／報表，屆時依實際需求決定。

## V4.0 一併評估的其他需求

都沒有排程，啟動 V4.0 時再決定要不要做。

- **酷澎公司統編訂單樣本**：其餘樣本（未出貨、多商品、數量大於 1、折扣、運費）已於 2026-12-28 取得並核對，見 V3.3.1。只差有統編的訂單，取得後核對統編與買方名稱欄位。
- **小型營運摘要**：今日／本月開票張數與金額、待處理工作數、同步異常數。
- **對外相容／自架**：Cloud API 穩定後撰寫 CYInvoice Self-hosted／Cloud Integration User Manual，定義部署需求、endpoint、schema、Device auth、Employee authorization、錯誤碼、版本、idempotency／reconciliation 語意；不得要求 CY ID 才能完成基本部署。非現役 V3 模式。
- **私有備份異機回復**：設計建議 age recipient encryption；待核准 recipient／獨立金鑰、備份位置、工具、RPO／RTO／retention 與真正異機 drill（現有 DPAPI 只證明原帳戶／機器本地回復）。人工維運回復：CYWEB／CYID／D1 故障先由各 owner 恢復服務，先保留目前 snapshot／新資料，核對 storage profile 與相容 Worker，遠端 restore 另以具體範圍批准；回復後舊 revoked Token／已用邀請不得倒退復活。設計見 [CLOUD_DISASTER_RECOVERY](CLOUD_DISASTER_RECOVERY.md)。
- **移除舊 Built-in Cloud 設定的相容／拒絕程式**：V3.0 已停用 Built-in Cloud，`IdentityProvider`、`MainForm`、`SettingsForm`、`LocalResetCoordinator` 等仍保留辨識舊設定並提示改用 CYID 的程式；使用者已決定不需相容舊版，可擇版清除。
- **Cloud Employee offline cache 完整性簽章**：未來可評估 server-signed snapshot 或等效完整性保護；沒有實際竄改事件、威脅模型提高或稽核需求時長期擱置。

## 明確不做

- CYInvoice 內的業務 Audit 查閱畫面：不做（使用者 2026-12-28）。單張發票／折讓的提出者、核准者與時間已在詳情「歷程」顯示；員工帳號異動與超級管理員轉移的稽核屬 CYID，由 CYWEB 頁面查閱（CYID／CYWEB 專案另行處理）。
- 不另建第二套本機財務／稽核資料權威；原 SQLite 歷史與現有 log 診斷保留。
- 本機備份／還原：不做；CYInvoice 是中介層，官方資料以光貿為準。
- 發票 Excel／CSV 匯出：不做；需要時使用光貿網站。
- 管理員開機待辦提醒：不做；沒有持續登入，無法可靠知道開程式的人是管理員。
- 真光貿交易驗收：不做（2026-12-10 使用者決定，光貿視為可信供應商，以公開契約為準）。
