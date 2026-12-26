# 共用帳號選單 `<cy-account-menu>`（v1）

右上角帳號選單（頭像＋姓名＋角色，點開有選單）是**所有 CYID consumer 共用的單一元件**，由 CYID 在 runtime 提供；consumer 不得複製程式碼。視覺與行為以 CY Web 目前的帳號選單為標準。本文是元件 API 的完整說明；consumer 的義務摘要在 `CONSUMER_INTEGRATION_STANDARD.md` §22。

元件**只負責畫面**：不讀 cookie、token、storage，不發任何網路請求，不決定權限。選單項目的內容與「登出」實際做什麼，都屬於各 App 自己。

## 載入

```html
<script type="module" src="/_cyid/ui/account-menu/v1.js"></script>
<cy-account-menu display-name="劉建昌" role="SUPER_ADMIN"></cy-account-menu>
```

- 路徑含大版本（`/v1/`）。同一路徑只做**向下相容的新增**；不相容變更一律發新路徑（`/v2/`），舊路徑維持到所有 consumer 遷移完成。
- 回應標頭：`Content-Type: text/javascript; charset=utf-8`、`Cache-Control: public, max-age=300`（修正約 5 分鐘內到達所有 App）、`Access-Control-Allow-Origin: *`、`Cross-Origin-Resource-Policy: cross-origin`、`X-Content-Type-Options: nosniff`。無需登入、不設也不讀 cookie；支援 `ETag`／`304`、`HEAD`、`OPTIONS`。
- **Consumer 以同源轉送提供（必須）：** 瀏覽器不直接連 CYID（CYID 的 workers.dev 位址不得寫進 consumer 頁面，REPO_POLICY 2.3.64）。每個 consumer Worker 開一條 `GET /_cyid/ui/account-menu/v1.js`，以既有 `IDENTITY` service binding 轉送到 CYID 的 `/ui/account-menu/v1.js`，原樣回傳 body 與 `Content-Type`、`Cache-Control`、`ETag`（並轉送 `If-None-Match`）；不得附加使用者 cookie 或任何憑證，也不得改寫內容或在 repo 存放副本。程式只有 CYID 一份。
- 因為是同源載入，consumer 的 CSP `script-src 'self'` 即可，不需加入其他來源。provider 仍提供 CORS 標頭，但 consumer 不應依賴跨來源載入。元件樣式優先使用 constructable stylesheet（`adoptedStyleSheets`，不受 `style-src` 限制）；不支援時才退回 shadow root 內的 `<style>`，此時嚴格 `style-src` 需允許 inline style。
- 不需要 `connect-src`、`img-src`、`font-src` 或 cookie 相關設定。

## 屬性

| 屬性 | 說明 |
|---|---|
| `display-name` | 姓名；頭像取第一個字，空白時顯示「人」。姓名與角色欄固定五個字寬（不論「管理員」或「一般使用者」、三字或五字姓名，按鈕一樣寬），超過以 … 截斷。 |
| `role` | `SUPER_ADMIN`／`ADMIN`／`USER`（其他值當 `USER`）。SUPER_ADMIN 金色、ADMIN 銅色，USER 中性。 |
| `role-label` | 選用。預設與 CY Web 相同：超級管理員／管理員／一般使用者。 |
| `compact` | 布林：手機模式只顯示頭像（`aria-label`＝「個人選單：<姓名>」）。`compact="auto"` 依 `(max-width: 820px)`（CY Web 的斷點）自動切換；`compact="false"` 等同未設。 |
| `signing-out` | 布林：登出中，「登出」disabled 並 `aria-busy`。 |
| `no-logout` | 布林：不顯示「登出」項。 |
| `theme` | `light`／`dark`／`system`（預設）。只影響**預設色**（見下），不覆蓋 host 頁面已定義的 token。 |

## 屬性（property）與 slot

- `element.items = [{ id, label, danger?, disabled? }]`：顯示在固定「登出」之前。`id`、`label` 必須是字串，其餘項目忽略。
- `slot="appearance"`：選用。放共用的 `<cy-theme-switch>`（`SHARED_THEME_SWITCH.md`）時，電腦版顯示在帳號按鈕左邊、手機版顯示在選單的「外觀」列；其他元素一律在選單內。放一個子元素（例如手機版的淺色／深色切換）會在選單中顯示一列「外觀」，位於「登出」之前。
- `element.close()`、唯讀 `element.open`。

## 事件（bubbles、composed）

- `cy-account-select`：`detail.id` 為被點選項目的 `id`。
- `cy-account-logout`：使用者點「登出」。App 自己呼叫登出 API；元件不登出任何東西。

選單在選取後關閉，焦點回到按鈕。

## 鍵盤與無障礙

按鈕 `aria-haspopup="menu"`、`aria-expanded`、`aria-controls`；選單 `role="menu"`（`aria-label="個人選單"`），項目 `role="menuitem"`。Enter／Space 開啟並聚焦第一項；按鈕上 ArrowDown／ArrowUp 開啟並聚焦第一／最後一項；選單內 ArrowUp／ArrowDown 循環、Home／End 跳首尾（略過 disabled）；Escape 或 Tab 關閉並讓焦點回到按鈕；點選單外關閉。

## 主題與顏色（鎖定）

顏色、字級、圓角、字型全部**鎖定在元件內**，使用 CY Web 的值；**各網站不得變更**（使用者 2026-12-21：所有網站的帳號選單一律相同，包括超級管理員金色、管理員銅色、一般使用者灰色）。元件不讀 host 頁面的 `--cy-*` 變數，Shadow DOM 也擋住外部樣式。

唯一可切換的是淺色／深色：`theme="light"`／`theme="dark"`；未指定時跟隨系統（`prefers-color-scheme`）。有「系統／淺色／深色」切換的 App，把自己的選擇同步到 `theme` 屬性。

| 角色 | 頭像底色 | 文字與頭像字 | 頭像外框 | 深色模式文字 |
|---|---|---|---|---|
| 超級管理員 | `#fff6dc` | `#7a5600`（加粗） | `#ebd49a` | `#e8c56b` |
| 管理員 | `#fbede4` | `#8f4523`（加粗） | `#e5c3ad` | `#e8a47f` |
| 一般使用者 | `#f1f1f6` | `#676b7e` | `#e3e3ec` | `#b6b4cb` |

## 載入失敗時的 fallback

元件註冊前（或腳本載入失敗），`<cy-account-menu>` 的子元素會照一般 HTML 顯示；註冊後元件改用 Shadow DOM，子元素（除 `slot="appearance"`）不再顯示。因此建議把最陽春的「姓名＋登出」放在子元素：

```html
<cy-account-menu display-name="劉建昌" role="ADMIN" compact="auto">
  <span>劉建昌</span> <button type="button" id="plain-logout">登出</button>
</cy-account-menu>
<style>cy-account-menu:not(:defined) { display: inline-flex; align-items: center; gap: 8px; min-height: 40px; }</style>
```

fallback 的「登出」由 App 自己綁定事件（與 `cy-account-logout` 處理同一個函式）。

## 責任歸屬

| 項目 | 擁有者 |
|---|---|
| 外觀、鍵盤、無障礙、版本相容 | CYID（本元件） |
| 選單項目（我的資料、待辦…）與其導向 | 各 App |
| 登出流程、Session、CSRF | 各 App（依 consumer standard §13） |
| 授權判斷 | 各 App 的 server；元件顯示不是授權來源 |

## 開發

- 原始碼：`ui/account-menu/v1.js`（手寫 ES module＋JSDoc，無建置依賴）。Worker 提供的內嵌版本由 `scripts/build-ui-assets.mjs` 產生到 `src/ui-assets.generated.ts`（`npm run build`／`npm test` 會自動重新產生；測試會檢查兩者一致）。
- 示範頁：`ui/account-menu/demo.html`（需以 HTTP 開啟）；瀏覽器驗收：`scripts/account-menu-browser-check.mjs`（需 Playwright＋Chrome，不屬 CI）。
