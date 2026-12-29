# 共用左邊目錄 `<cy-side-nav>`（v1）

左邊目錄是**所有 CYID consumer 共用的單一元件**，由 CYID 在 runtime 提供；consumer 不得複製程式碼。外觀與行為以 CY Web 為標準。consumer 的義務摘要在 `CONSUMER_INTEGRATION_STANDARD.md` §23。

- 電腦版：216px 的直欄（視窗 1180px 以下為 200px；頁面格線請用 `auto`），上方品牌區、下方分組項目。
- 手機版（`max-width: 820px`）：從左邊滑出的選單，由 `<cy-nav-toggle>`（≡）開啟；點背景、✕、Esc 或選了項目就收起，焦點回到 ≡。

元件只負責畫面：不讀 cookie、token、storage，不發網路請求，不決定權限。

## 載入

```html
<script type="module" src="/_cyid/ui/side-nav/v1.js"></script>
<cy-side-nav id="nav" app-name="價格觀測室" home-href="#search" accent="petrol" theme="light">
  <a href="#search">查價</a> <a href="#tracked">追蹤商品</a>
</cy-side-nav>
<header><cy-nav-toggle for="nav"></cy-nav-toggle> …</header>
```

有 `<cy-theme-switch>` 的頁面由它同步 `theme`，App 不必自己設。轉送、快取、CSP 與版本規則和 `<cy-account-menu>` 相同（`SHARED_ACCOUNT_MENU.md`「載入」）：consumer Worker 以 `IDENTITY` service binding 同源轉送 `GET /_cyid/ui/side-nav/v1.js`。

子元素是載入失敗時的 fallback，放一組可用的純連結；元件註冊後不再顯示。頁面需為元件保留寬度，並避免載入瞬間閃出 fallback：

```css
cy-side-nav:not(:defined) { display: block; width: 216px; padding: 12px 10px; }
cy-side-nav:not(:defined) > * { display: block; animation: cy-nav-fallback 0s 1.5s both; }
@keyframes cy-nav-fallback { from { visibility: hidden; } to { visibility: visible; } }
@media (max-width: 820px) { cy-side-nav:not(:defined) { width: auto; } }
```

## 品牌區規則（使用者 2026-12-27）

| 網站 | 上 | 下 |
|---|---|---|
| CY Web（`brand="suite"`） | 志遠企業管理系統（`app-name`） | CY Web（`subtitle`） |
| 其他所有 App | 灰色小字「志遠 ChihYuan」（元件內建，不可改） | App 主標題（`app-name`） |

## `<cy-side-nav>` 屬性

| 屬性 | 說明 |
|---|---|
| `app-name` | 主標題 |
| `brand` | `suite` 只給 CY Web；其他 App 不設 |
| `subtitle` | 只在 `brand="suite"` 時顯示 |
| `icon` | 同源圖示網址，預設 `/icon.svg` |
| `home-href` | 點品牌區前往的網址，預設 `#` |
| `active` | 目前頁面的項目 `key` |
| `accent` | `blue`（預設）、`rose`、`petrol` |
| `theme` | `light`／`dark`；未指定時跟隨系統 |
| `open` | 手機選單是否開啟（由元件維護） |

`groups` property：`[{ key?, label?, sortable?, items: [{ key, label, href?, icon?, iconSrc?, badge?, external?, disabled?, title? }] }]`。`icon` 是 24×24 線條圖示的 SVG path `d` 陣列；`iconSrc` 是圖片網址；`badge` 是大於 0 的數字才顯示；沒有 `href` 的項目是按鈕。方法：`show()`、`close()`。

## 事件（bubbles、composed）

| 事件 | 說明 |
|---|---|
| `cy-nav-select` | `detail.key`。`preventDefault()` 可取消連結，由 App 自己換頁。按 Ctrl／⌘／中鍵開新分頁時不發出 |
| `cy-nav-home` | 點品牌區，可 `preventDefault()` |
| `cy-nav-toggle` | `detail.open`，手機選單開關 |
| `cy-nav-reorder` | `detail.group`、`detail.keys`：按 ✓ 後的新順序。App 負責儲存；存不成就把 `groups` 設回原順序 |

## 自行排序（1.1.0，選用；使用者 2026-12-30）

- 分組設 `sortable: true`（要有 `key`、`label`，至少兩項）時，分組名稱右邊多一顆小按鈕。**只有 CY Web 的「業務模組」使用，其他網站不提供。**
- 按下後才進入排序：按鈕變成 ✓／✕，該組每一列微微晃動，按住任意位置就能拖動，點了不會換頁，其他分組暫時不能點。鍵盤用上下鍵移動。
- ✓ 發出 `cy-nav-reorder`（順序有變才發），✕、Esc、收起手機選單都回到原順序。系統設定「減少動態效果」時不晃動。
- 元件不儲存順序，也不發網路請求。

## 開發

原始碼 `ui/side-nav/v1.js`；內嵌版本由 `scripts/build-ui-assets.mjs` 產生。瀏覽器驗收：`scripts/side-nav-browser-check.mjs`（需 Playwright＋Chrome，不屬 CI）。
