# 共用深淺色切換 `<cy-theme-switch>`（v1）

「系統／淺色／深色」切換是所有 CYID consumer 共用的單一元件，由 CYID 在 runtime 提供（`/ui/theme-switch/v1.js`）；外觀以 CY Web 為標準。轉送、快取、CSP 與版本規則和 `<cy-account-menu>` 相同（`SHARED_ACCOUNT_MENU.md`「載入」），consumer 轉送路徑為 `/_cyid/ui/theme-switch/v1.js`。consumer 的義務摘要在 `CONSUMER_INTEGRATION_STANDARD.md` §24。

## 位置

**預設放在帳號選單裡**（與 CY Web 相同）：

```html
<cy-account-menu compact="auto">
  <cy-theme-switch slot="appearance" cookie="cywm-ui-theme"></cy-theme-switch>
</cy-account-menu>
```

- 電腦版：帳號按鈕左邊，三選一。
- 手機版（≤820px）：帳號選單打開後的「外觀」列，一顆太陽／月亮按鈕。

位置不規定死（使用者 2026-12-27）：App 有需要時可以把 `<cy-theme-switch>` 單獨放在別的地方，不加 `slot` 即可；樣式仍相同。

## API

| 名稱 | 說明 |
|---|---|
| `cookie` | 記住選擇的 cookie 名稱，各 App 自訂，必須以 `-ui-theme` 結尾；不符或未設時只在本頁有效。 |
| `variant` | `auto`（預設，≤820px 為單鍵）／`segmented`（一律三選一）／`button`（一律太陽／月亮單鍵）。 |
| `value`（property） | `system`／`light`／`dark`；設定時直接套用並記住，不發事件。 |
| `dark`（唯讀 property） | 目前畫面是否為深色（含跟隨系統）。 |
| `cy-theme-change` | 使用者切換後發出，`detail = { value, dark }`，bubbles、composed。 |

元件負責：在 `<html>` 設 `data-cy-theme="light|dark"`（跟隨系統時移除）、同步頁面上 `<cy-side-nav>` 與 `<cy-account-menu>` 的 `theme`、寫入上述 cookie。只讀寫這一個偏好 cookie，不碰登入 cookie、token、storage、網路。

## App 要做的事

1. CSS 以 `:root[data-cy-theme="dark"]` 與 `@media (prefers-color-scheme: dark) { :root:not([data-cy-theme="light"]) }` 提供深色值。
2. `<head>` 放一支阻擋式小程式，在第一次繪製前把 cookie 套到 `<html>`，避免閃一下淺色（元件是非同步載入）。
3. 不要再自己設定 `<cy-side-nav>`、`<cy-account-menu>` 的 `theme`。

元件載入失敗時不顯示切換，畫面仍依上次選擇或系統設定顯示。
