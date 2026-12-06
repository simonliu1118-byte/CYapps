export const approvalSteps = [
  "approval_started", "approval_request_check", "approval_official_check", "approval_official_checked",
  "approval_save_started", "approval_saved", "void_approval_official_check", "void_approval_saved",
] as const;

export function approvalReadbackRequired(code: string): boolean {
  return code.endsWith("READBACK_REQUIRED") || code.endsWith("READBACK_ONLY");
}

export function describePreApproval(status: unknown, state: unknown, code: unknown, step: unknown, reviewer?: string) {
  if ((status !== "open" && status !== "review") || state !== "problem" || typeof code !== "string" || !code)
    return undefined;
  if (approvalReadbackRequired(code)) return {
    label: "核准結果待確認",
    step: "寫入核准紀錄",
    reason: "雲端尚未確認核准紀錄是否已寫入。",
    next: "只讀回原申請與核准紀錄，請勿再次核准或送出。",
  };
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
