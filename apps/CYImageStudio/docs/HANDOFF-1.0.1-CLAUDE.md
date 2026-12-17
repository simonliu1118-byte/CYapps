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

## 發布
使用者已授權合併與部署。僅 main 可手動觸發 .github/workflows/cyimagestudio-deploy.yml；不可由 PR push 自動發布。
部署後必須確認 workflow Verify live release 成功，release.json commit 與 main 一致；再進行人工登入與視覺驗收。
