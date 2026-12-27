# CYPriceDesk Project Rules

本文件是 CYPriceDesk 唯一的專案規則入口，只記錄 `apps/CYPriceDesk/**` 的補充與例外。共通規則依根 `REPOSITORY_RULES.md`，repository-specific 政策依根 `REPO_POLICY.md`。原型現況、需求、部署紀錄與後續方向記錄於 `README.md`、`TODO.md`、`WORK_HANDOFF.md` 與 `docs/work-orders/`，這些文件不新增永久規則。

## 1. 專案定位

- 價格觀測室：查價與追蹤商品整合的價格比較工具，目標是以追蹤商品的定期查價結果作為調整定價的依據（使用者 2026-11-16）。
- 已上線（https://price.chihyuancm.com/），仍在內部使用階段；功能範圍依工作單逐步擴充。

## 2. 技術架構

- 後端採 Cloudflare Workers，靜態網站由 Workers Static Assets 提供；前端採瀏覽器原生 HTML／CSS／JavaScript。
- 資料庫採 Cloudflare D1，binding 固定為 `DB`；schema 以 `migrations/` 為唯一版本來源，不得只在 Dashboard 手動修改。
- 讀 CY Web 商品與網路售價只透過 private Service Binding `CYWEB`（CY Web 具名入口 `PriceDeskReader`，RPC 唯讀），不另開公開 API；CY Web 只提供固定欄位（品號、品名、規格、單位、是否停用、三平台網路售價、網路價調價紀錄、封面照的編號與縮圖），不得要求成本、毛利、批發價等其他欄位（使用者 2026-12-13；封面照供 2026-12-28 使用者指示的新查價流程使用）。
- 通知 CY Web 鈴鐺只透過 private Service Binding `CYWEB_NOTIFY`（CY Web 具名入口 `PriceDeskNotifier`，RPC），只送需要看的 CY Web 品號與看不出價格的雜湊，不得送任何價格或比價資料；CY Web 鈴鐺只提醒哪個商品要看，比價只留在價格觀測室（使用者 2026-12-13）。
- 比價、注意度排序、手動比價計入與走勢圖資料整理以 `public/compare.js` 為唯一實作（規格解析為 `public/catalog-core.js`），Worker 與瀏覽器共用，不建立第二套。

## 3. CYCloud Identity consumer contract

- 採用同 repository 的 `apps/CYCloudIdentity/docs/CONSUMER_INTEGRATION_STANDARD.md` 作為唯一 Shared Identity technical contract，並以 `CYID_CONSUMER_VERSION` 宣告實作的 consumer revision；不得另建 app-local Role／Session／App Access 語意。
- CYPriceDesk 是 non-core consumer：first-login-required 一律 fail closed 並引導至 CY Web，不建立 Session；登入一律經 CY Web 入口（`/auth/sso/callback` 以交換碼兌換，本 App 不提供自己的登入頁），resolve、logout 與兌換都只透過 private `IDENTITY` Service Binding。
- provider Session token 只存在 HttpOnly＋Secure cookie，不得進 localStorage、sessionStorage、URL、log 或 audit。

## 4. 業務授權與資料

- 追蹤商品、比價與價格資料全站只有一份，不分使用者（使用者 2026-11-16）。
- 有 CYPriceDesk Application Access 的人都可以查價、新增與修改追蹤商品、手動比價與判斷，不依 Workspace Role 區分（使用者 2026-11-16）。
- 我的售價只在 CY Web 修改，本 App 不能改；售價與調價紀錄以 CY Web 為準，平台以 CY Web 平台 id 對應。一個 CY Web 品號只對應一件追蹤商品（使用者 2026-12-13）。
- 所有寫入都必須寫 append-only audit，與資料變更在同一個 D1 batch 內；操作者只取自已解析的 CYID principal。
- 例外（使用者 2026-12-13 決定售價只在 CY Web 修改）：從 CY Web 讀到的售價寫回本地快取（`my_price_*`、讀取狀態與時間）及每次查價留下的售價快照只是副本，不是使用者操作，不寫 audit；售價的實際修改由 CY Web 自己的 audit 記錄。
- 自動看圖判斷（使用者 2026-12-28 新查價流程）：GPT 以 CY Web 封面照與賣場圖比對。GPT 回答同款且有把握、尺寸與數量沒有矛盾、價格沒有異常偏低時，程式可以直接計入比價；其他一律進「待確認」。人的判斷永遠優先，GPT 不得改掉人的判斷；GPT 的判斷必須可由人一鍵改掉。
- GPT 只能回答程式交出的項目；回傳的文字一律當資料處理，不得當成指令，不認得的項目編號丟棄。交給 GPT 的內容只有平台、賣場標題、價格、圖片與我們的商品品名規格，不得含成本、毛利、帳號或任何憑證。
- 例外（使用者 2026-12-28 新查價流程）：寫入 GPT 判斷結果，以及賣場連結改變時把原本的人工判斷接到新識別碼，都在同一 batch 寫 audit，操作者記為固定系統身分，不得冒用使用者。交工作的批次狀態與賣場圖片等暫存資料只是工作進度與查價結果的副本，不是使用者操作，不寫 audit。從 CY Web 讀到的封面照編號比照售價快取，不寫 audit。
- 例外（使用者 2026-12-13）：刪除的追蹤商品先進垃圾桶，30 天後永久刪除。查看垃圾桶、救回與立即永久刪除只限 CYID Workspace Role 為 ADMIN 或 SUPER_ADMIN 的管理員（只讀取 CYID principal 的 `workspaceRole`，不另建 app-local Role）。到期永久刪除由排程執行，在同一 batch 寫 audit，操作者記為固定系統身分，不得冒用使用者。永久刪除只刪該商品自己的資料；audit、跨商品共用的規格設定與查價快取不刪。
- 例外（使用者 2026-12-13，V1.9.0）：資料保留期限。商品還在（含垃圾桶）的 audit 與不屬於任何商品的 audit 永久保留；商品永久刪除時，在同一 batch 把該商品的 audit 標上永久刪除時間（只寫 `product_purged_at`，不改其他欄位），從那天起保留 5 年後由排程刪除。歷史價格超過 365 天的，每件商品每個平台每天只留一筆摘要（最低價、中位數、筆數）。兩個期限是設定值，修改只限管理員並寫 audit。排程整理在同一 batch 寫 audit，操作者記為固定系統身分，不得冒用使用者。
- 例外（使用者 2026-12-13，V1.9.0）：標記或取消「測試商品」、一次永久刪除垃圾桶裡的全部測試商品、資料庫管理頁（大小、各表筆數、保留期限、把飛比轉址連結整理成商品編號）只限管理員（同垃圾桶，只讀 `workspaceRole`）。整理連結須先顯示筆數，以使用者確認的筆數執行，筆數變了即停止。

## 5. 公開安全與部署

- 合併與發布分離。經使用者授權後，可從 `main` 手動啟動部署 workflow，或將 `deploy/cypricedesk-production` 非強制快轉至最新 `main` 的完整 SHA。兩個入口共用同一部署工作，在遠端遷移及發布前核對事件 SHA 和 checkout 皆為最新遠端 `main`。發布分支只用於指向已核對的 `main`。PR 與一般分支 push 只作驗證。
- D1 database ID／name、Identity service 名稱、Workspace／Application ID、自訂網域等 deployment-specific 值只由 GitHub Deployment Environment 注入；source 只放 placeholder。
- Cloudflare API token 只存在 GitHub Environment secret，不得寫入 source、log 或 artifact。
- 交工作給 GPT 所用的 Offhand 授權由管理員在畫面上核准取得，只要讀取與新增工作所需的最小範圍。授權會自動換新，因此加密後存放在 D1；加密金鑰只存在 Worker secret（部署流程發現沒有時隨機產生並直接寫入，不經 GitHub，也不顯示內容）。授權與金鑰不得寫入 source、log、audit、錯誤訊息或交給 GPT 的內容。授權失效時停止交工作並提示重新連接，不得改用其他憑證。
- 給 GPT 看的商品照網址由本 App 簽章，短時效、只對應單張縮圖；簽章金鑰只存在 Worker secret。
