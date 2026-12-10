import { amegoCodeText, g0401Disposition, g0501Disposition } from "./amego-allowance-codes";

export const approvalSteps = [
  "approval_started", "approval_request_check", "approval_official_check", "approval_official_checked",
  "approval_save_started", "approval_saved", "void_approval_official_check", "void_approval_saved",
] as const;

// An approval response that could not be confirmed. Once the fenced failure
// write has stored it on a still-pending row, the same statement proved that no
// approval grant exists and the revision is unchanged: nothing was saved.
function approvalUnconfirmed(code: string): boolean {
  return code.endsWith("READBACK_REQUIRED") || code.endsWith("READBACK_ONLY");
}

export function describePreApproval(status: unknown, state: unknown, code: unknown, step: unknown, reviewer?: string) {
  if ((status !== "open" && status !== "review") || state !== "problem" || typeof code !== "string" || !code)
    return undefined;
  const next = status === "review"
    ? (reviewer ? `請由原覆核主管 ${reviewer} 重新核准。` : "請由原覆核主管重新核准。")
    : "確認問題已排除後，可由任一主管重新核准。";
  if (step === "approval_official_check" || step === "void_approval_official_check" ||
      code.startsWith("OFFICIAL_QUERY_") || code === "ALLOWANCE_APPROVAL_PROOF_INVALID_OR_STALE") return {
    label: "核准未完成",
    step: "向光貿查詢原發票",
    reason: "未能取得或核對光貿的原發票／折讓資料。請先確認原單資料與光貿連線。",
    next,
  };
  if (approvalUnconfirmed(code)) return {
    label: "核准未完成",
    step: "寫入核准紀錄",
    reason: "雲端已確認本次核准沒有保存，未配號也未送光貿。",
    next,
  };
  if (step === "approval_save_started" || step === "approval_saved" || step === "void_approval_saved") return {
    label: "核准未完成",
    step: "寫入核准紀錄",
    reason: "雲端未能保存本次核准。請先重新整理並確認仍可核准。",
    next,
  };
  return {
    label: "核准未完成",
    step: step === "approval_started" || step === "approval_request_check" || step === "approval_official_checked" ||
      code.includes("AUTH") || code.includes("COMPANY_CHANGED") ? "確認主管身分與權限" : "核准步驟尚未取得",
    reason: code.includes("COMPANY_CHANGED") ? "公司設定已變更，請先核對目前公司設定。"
      : step ? "主管權限、裝置授權或申請版本未能通過核對。請確認權限並重新整理。"
        : "這次核准沒有留下可辨識的步驟。請重新整理查看原申請狀態。",
    next,
  };
}

// Problems after approval (the request is carried out by the program).
export function describeExecutionProblem(code: string): { reason: string; next: string } {
  if (code === "AMEGO_UPLOAD_FAILED") return {
    reason: "光貿已收下，但上傳財政部失敗。",
    next: "請管理員與光貿聯繫處理；光貿狀態恢復正常後，系統會自動確認並結案。",
  };
  if (code === "ALLOWANCE_NUMBER_CONTENT_MISMATCH") return {
    reason: "光貿已有這個折讓號碼，但內容與申請不一致。",
    next: "為避免重複開立，系統不會自動重送或換號；請管理員到光貿後台核對。",
  };
  const amego = /^AMEGO_(\d+)$/.exec(code);
  if (amego) {
    const value = Number(amego[1]);
    const text = amegoCodeText(value);
    return g0401Disposition(value) === "configuration" || g0501Disposition(value) === "configuration"
      ? { reason: text + "，光貿未收下這次送出。", next: "請管理員修正公司設定中的光貿帳號資料；修正後系統會自動重送。" }
      : { reason: text + "，光貿未收下這次送出。", next: "系統會自動重送，不需要人工處理。" };
  }
  return { reason: code, next: "系統會繼續自動查證與處理。" };
}
