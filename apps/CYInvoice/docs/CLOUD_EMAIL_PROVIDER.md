# CYInvoice Cloud Email Provider Note

此文件只記錄非敏感的 Email Provider 工程狀態與切換原則。不得寫入 API Key、SMTP 密碼、真實收件人 Email、OTP、Cloudflare Secret 或其他機密資料。

更新日期：2026-11-05。原Cloud0.9.14部署已核對原Email Provider／Secret名稱繼承，未讀值、未更換供應商，也未測寄新郵件；因此不把下面2026-10-09帳號／網域與寄達紀錄當成今日重新驗證。最新工程／維護停點見 [MCP交接](V3_2_C_CLOUDFLARE_MCP_HANDOFF.md)，待驗項只在TODO／延期驗收清單追蹤。

## 歷史帳號與寄信證據（2026-10-09）

- 已建立 Resend 帳號，登入方式為 GitHub Sign-In。
- 目前尚未持有可供 CYInvoice 驗證寄件的自有網域，因此 Resend 暫不作為正式 OTP 寄件來源。
- 已建立 Brevo 帳號，並完成可用寄件 Sender 的 Email 驗證。
- Brevo runtime 寄信已接線，bootstrap OTP 曾實機寄達；9/29 staged deployment 已通過 required secret-name presence gate。這是既有驗證證據，不代表本次重新查詢 API Key／寄件狀態。
- 目前 V3.0 reference backend 的開發寄信 Provider 定為 **Brevo**。
- Resend 保留為已實作的可切換 Provider；日後取得自有網域並完成網域驗證後，可切回 Resend。
- 所有 Provider API Key 都不得提交至 repository；只能放在 Cloudflare Worker Secret 或等價的後端 Secret Store。

## 現行Email transport邊界

CYInvoice裝置配對／邀請／復原的郵件沿原consumer owner；中央Employee帳號／密碼／Email驗證由CYID／CYWEB管理。Email Provider只負責郵件傳輸，不能取代身份或App Access權威。

因此 Windows Client 與 Cloud API contract 不得綁定特定寄信廠商。Email Sender 必須維持 provider-neutral，可由 reference backend 切換不同供應商，而不影響 Windows 端的 Workspace／Device／SUPER_ADMIN／OTP 流程。

目前 Worker Email transport 已保留以下 adapter：

- `brevo`：目前 reference backend 預設開發 Provider。
- `resend`：未來取得自有網域後可直接切回。

切換 Provider 只修改 Worker runtime configuration，不修改 Windows Client，也不改 OTP API contract。

## Brevo runtime configuration

正式接線時使用：

- `EMAIL_PROVIDER=brevo`
- `BREVO_API_KEY`：Cloudflare Worker Secret。
- `EMAIL_FROM`：已驗證 Sender；實際 Email 不寫入 Public repository。

Employee Email／forgot-password／SUPER_ADMIN transfer 的端到端寄信與有效期／重寄仍需實機驗收，見 [發行後待驗收](POST_RELEASE_ACCEPTANCE.md)；不得將 bootstrap 的寄達證據當作所有 OTP scope 已驗收。曾觀察到約 7 分鐘延遲，Worker 無刻意延後排程；必要時可做不含 Email／OTP／Token 的 provider timing telemetry。

## 未來切回 Resend 的條件

當日後取得自己的網域時：

1. 在 Resend 驗證該網域與必要 DNS 記錄。
2. 建立 CYInvoice 專用寄件地址，例如 `verify@<owned-domain>` 或專用子網域。
3. 將 `EMAIL_PROVIDER` 切換為 `resend`。
4. 將 Resend API Key 設為 `RESEND_API_KEY` Cloudflare Worker Secret，並更新 `EMAIL_FROM`。
5. Windows Client 與 OTP API contract 不需因此修改。

此切換只屬於後端 transport 變更，不應改變 OTP 的有效期限、錯誤次數限制、重寄冷卻、單次使用、hash-at-rest、Recovery Email 或 SUPER_ADMIN 驗證規則。
