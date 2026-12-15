# CYInvoice 工作單

工作單是 `REPOSITORY_RULES.md` §11.4 的交接文件，只在使用者指示 Claude 開立工作單、轉交 GPT 製作時使用：Claude 與使用者討論定案後撰寫 → 使用者轉交 GPT 執行並填「完成報告」→ Claude 審查。一個版本一張，檔名 `WO-<版本>.md`；同一版本的後續 Build 沿用同一張，在完成報告與審查紀錄分 Build 記錄。工作單描述需求與狀態，不是規則來源；規則仍以 `REPOSITORY_RULES.md`、`REPO_POLICY.md`、本專案 `PROJECT_RULES.md` 為準。

格式同 [`apps/CYERPAutoQuery/docs/work-orders/README.md`](../../../CYERPAutoQuery/docs/work-orders/README.md)：執行限制、背景、已定案事項、範圍、不做、實作指引、驗收清單、實機驗證要求、完成報告、審查紀錄。

| 版本 | 工作單 | 內容 |
| --- | --- | --- |
| V3.3.0 | [WO-3.3.0.md](WO-3.3.0.md) | 上傳問題分類與跨機顯示、結果不明由雲端查明重開、自動訂單編號撞號換號、狀態列「檢查更新」 |
