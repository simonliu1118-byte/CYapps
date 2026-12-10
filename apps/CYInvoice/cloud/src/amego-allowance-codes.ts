// AMEGO API error codes (光貿 API 文件「API 錯誤代碼」, invoice.amego.tw/info_detail?mid=71).
// code 0 is success; every other documented code is a definite answer that the
// request was NOT accepted. Nothing here is ambiguous: only a missing or
// unreadable response is an unknown result.

// Generic service codes: AMEGO is busy/maintaining. Nothing was created; the
// same request (same number) may be sent again later.
const TEMPORARY = new Set([10, 18, 21]);
// Account/credential configuration codes. Nothing was created; the company
// settings must be corrected, then the same request is sent again.
const CONFIGURATION = new Set([11, 12, 13, 14, 15, 16, 19, 22]);

export type G0401Disposition = "accepted" | "collision" | "retry" | "configuration" | "returned";
export type G0501Disposition = "accepted" | "already_voided" | "wait" | "retry" | "configuration" | "returned";

export function g0401Disposition(code: number): G0401Disposition {
  if (code === 0) return "accepted";
  if (code === 4040161 || code === 4040162) return "collision";
  // 4040152 原發票開立中, 4040158 原發票有未處理的排程: AMEGO is still processing.
  if (TEMPORARY.has(code) || code === 4040152 || code === 4040158) return "retry";
  if (CONFIGURATION.has(code)) return "configuration";
  return "returned";
}

export function g0501Disposition(code: number): G0501Disposition {
  if (code === 0) return "accepted";
  if (code === 4050132) return "already_voided";
  // 4050131 折讓開立中, 4050141 等待折讓開立／作廢折讓.
  if (code === 4050131 || code === 4050141) return "wait";
  if (TEMPORARY.has(code)) return "retry";
  if (CONFIGURATION.has(code)) return "configuration";
  return "returned";
}

const TEXT: Record<number, string> = {
  10: "光貿系統停機維護中", 11: "光貿統編不可為空值", 12: "光貿統編錯誤", 13: "光貿 API 未啟用",
  14: "光貿 IP 錯誤", 15: "光貿時間錯誤", 16: "光貿簽名驗證錯誤", 18: "光貿無法建立資料庫連線",
  19: "公司停權，無法使用光貿 API", 20: "送出資料不是 JSON 格式", 21: "光貿人數過多，請稍後",
  22: "尚未申請光貿 API 串接", 23: "送出資料應為陣列",
  4040112: "送出資料應為陣列", 4040113: "商品明細應為陣列", 4040121: "折讓單號空白或超過16字",
  4040122: "折讓日期錯誤", 4040123: "折讓種類錯誤", 4040124: "原發票號碼錯誤", 4040125: "原發票日期錯誤",
  4040126: "買方統編錯誤", 4040127: "買方名稱錯誤", 4040128: "買方地址錯誤", 4040129: "買方電話錯誤",
  4040130: "買方信箱錯誤", 4040131: "商品明細錯誤", 4040132: "一張折讓單只能折讓同一張發票",
  4040133: "一張折讓單只能折讓同一張發票", 4040134: "原品名錯誤", 4040135: "數量錯誤", 4040136: "單價錯誤",
  4040137: "小計錯誤", 4040138: "稅金錯誤", 4040139: "稅金必須為整數", 4040140: "課稅別錯誤",
  4040141: "營業稅額錯誤", 4040142: "金額合計錯誤", 4040145: "折讓種類不可為買方開立",
  4040151: "原發票日期錯誤", 4040152: "原發票開立中", 4040153: "原發票已作廢", 4040154: "原發票已註銷",
  4040155: "原發票類型錯誤", 4040156: "原發票不存在", 4040157: "與原發票買方統編不一致",
  4040158: "原發票有未處理的排程", 4040159: "原發票無權限折讓", 4040161: "折讓單號已存在",
  4040162: "折讓單號已存在作廢折讓", 4040163: "折讓類型錯誤",
  4040171: "折讓金額已大於原發票開立金額", 4040173: "加上其他折讓後已大於原發票開立金額",
  4050112: "送出資料應為陣列", 4050121: "折讓單號錯誤", 4050131: "折讓開立中", 4050132: "折讓已作廢",
  4050133: "折讓類型錯誤", 4050134: "折讓單不存在", 4050135: "已超過修改期限", 4050141: "等待折讓開立／作廢",
};

export function amegoCodeText(code: number): string {
  const text = TEXT[code];
  return text ? `光貿回覆 ${code}：${text}` : `光貿回覆代碼 ${code}`;
}
