# CYImageStudio V1.0.1 — Claude Handoff

日期：2026-12-18
Repository: simonliu1118-byte/CYapps
Project: apps/CYImageStudio
PR: #711
Branch: cyimagestudio/v1.0.1-live-shadow-toolbar
Base: main

## 本版需求與實作
1. 商品照陰影從確認式 dialog 改為圖片旁的非模態浮動面板；checkbox、模糊、X/Y 偏移、不透明度即時更新 Fabric 預覽。
2. 選取物件浮動工具列改為 SVG icon + 中文 title/aria-label，新增垂直置中；保留原有水平置中、圖層順序、文字對齊、顏色、重設、刪除。
3. Fabric.js 5.3.0 旋轉控制點採自訂雙向弧形 SVG cursor。
4. compose.js trim() 使用 alpha >= 13/255 作為邊界判斷，裁切不改變原始像素值。
5. VERSION 與 package.json 更新為 1.0.1，CHANGELOG 更新。

## 驗證
GitHub Actions CYImageStudio Check run 50126314588：success（PR commit 672257bf150b5553ede5ef31a4c35ff954ed91b3）。
Governance Check 同批通過。
CI 涵蓋 Node 單元測試、語法、建置、公開安全掃描、Playwright smoke、參考輸出、Cloudflare dry-run。
Playwright smoke 更新 icon 名稱、陰影 slider 即時更新、數字同步、水平/垂直置中；新增低透明雜點裁切測試。
注意：尚未在正式網站進行人工視覺驗收；使用者提供的原始 WebP 未直接進 CI，測試是同條件合成 fixture。

## Claude 後續審查重點
- 即時陰影每次 input 呼叫 checkpoint()：確認 undo/redo 是否需要合併拖曳中的歷史記錄。
- 關閉陰影浮動面板時的點擊外部、視窗縮放、物件移動定位。
- 旋轉控制點 cursor 是否在 Fabric 5.3.0 旋轉時維持可見；若有控制點覆寫需修正。
- 浮動工具列在窄螢幕的溢出、tooltip 可讀性、icon 語意。
- 使用者原始 WebP 的 alpha 邊界與 5% 門檻是否符合實際視覺需求。
- 不得改變 compose.js 唯一合成路徑、CYID/R2 權限、正式素材及既有像素基準。

## 合併與正式部署結果（2026-12-18 更新）
- PR #711（V1.0.1 功能）已合併，merge commit `34d435483ebf3208cea20ac2a54f0c1861d4b46c`。
- PR #712（新增 `deploy/cyimagestudio-production` 部署分支觸發）已合併，commit `6fe186b5d70d150d5365aac8dcf2e6cb4e226eb9`。
- 部署分支已建立並更新至當時的 main。首次部署 Run [50128608857](https://github.com/simonliu1118-byte/CYapps/actions/runs/50128608857) 失敗：GitHub API 顯示 runner_id=0、steps=[]，沒有進入 Runner；可能是 Environment 分支政策，尚未確認確切原因，不能認定為 Worker 程式失敗。
- PR #713 增加 main 上部署 workflow 檔更新時的 push 觸發後已合併，commit `39991d46b3f415a34ecc872b54d8ad20b6ce3db1`。
- 後續正式部署 Run [50133969034](https://github.com/simonliu1118-byte/CYapps/actions/runs/50133969034)：**completed / success**，來源 main，部署 commit `39991d46b3f415a34ecc872b54d8ad20b6ce3db1`。工作流程內含 Verify live release 步驟，Run 整體成功。
- 目前 `.github/workflows/cyimagestudio-deploy.yml` 支援 main 的手動 workflow_dispatch、部署分支 push，以及 main 上該 workflow 檔變更時的 push。部署 job 仍要求 checkout commit 等於遠端 main。
- **尚未進行正式網站人工視覺驗收**；原始 WebP 實際操作、旋轉游標、陰影面板與 undo/redo 仍列入 Claude 審查與驗收項目。
- **後續注意：** PR #713 的 main workflow 檔 push 觸發屬部署後備途徑；Claude 應確認 Environment branch policy，決定部署分支觸發是否需要調整設定，並評估是否移除 main push 後備觸發，以維持人工授權發布原則。
