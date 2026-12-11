// Read model of one cross-machine invoice void (operation "invoice_void").
import {decryptCompanyBusinessData} from "./company-settings";
import {allowanceParticipantText,type AllowanceActor,type CloudAllowanceContext} from "./allowance-frozen-store";
import {describeExecutionProblem} from "./allowance-approval-display";
import {amegoCodeText} from "./amego-allowance-codes";
import {loadInvoiceVoid,PAPER_STATE_TEXT} from "./invoice-void-requests";
import {invoiceVoidReturnReason} from "./invoice-void-one-shot-coordinator";

export function invoiceVoidProgress(row:{status:unknown;execution_state:unknown;last_error:unknown;returnedAt?:unknown}):string{
 if(row.returnedAt)return "已退回";
 if(row.execution_state==="completed")return "已作廢";
 if(row.execution_state==="problem")return row.last_error==="AMEGO_UPLOAD_FAILED"?"上傳財政部失敗":"處理未完成";
 if(row.status==="open")return "待主管核准";
 return "已核准，正在向光貿作廢";
}
const isManager=(a?:AllowanceActor|null)=>a?.workspaceRole==="ADMIN"||a?.workspaceRole==="SUPER_ADMIN";
export async function invoiceVoidView(db:D1Database,t:{workspaceId:string;applicationId:string},ctx:CloudAllowanceContext,
 access:{actor:AllowanceActor}|{deviceRead:true}){
 const v=await loadInvoiceVoid(db,t.workspaceId,t.applicationId,ctx);
 const actor="actor" in access?access.actor:null;
 const pending=v.status==="open"&&!v.returnedAt&&v.executionState!=="completed";
 // Pending requests need an employee: managers, or the requester for the own request.
 if(pending&&(!actor||(!isManager(actor)&&actor.employeeId!==v.requesterActorId)))throw new Error("MANAGER_REQUIRED");
 const attempt=await db.prepare(`SELECT provider_code,started_at FROM invoice_void_attempts WHERE application_id=?1 ORDER BY attempt DESC LIMIT 1`)
  .bind(t.applicationId).first<{provider_code:number|null;started_at:string}>();
 const rows:Array<{label:string;value:string}>=[];
 const add=(label:string,value:unknown)=>rows.push({label,value:value===null||value===undefined||value===""?"－":String(value)});
 const progress=invoiceVoidProgress({status:v.status,execution_state:v.executionState,last_error:v.lastError,returnedAt:v.returnedAt});
 add("處理狀態",progress);add("發票號碼",v.invoiceNumber);add("作廢原因",v.reason);
 add("紙本證明聯",PAPER_STATE_TEXT[v.paperReceiptState]);
 add("申請員工",allowanceParticipantText(v.requesterActorId,v.requester));add("申請時間",v.createdAt);
 add("核准主管",v.approvalKind==="requester"?"申請人自行送出（不需主管核准）":v.managerActorId?allowanceParticipantText(v.managerActorId,v.managerParticipant):"尚未核准");
 add("核准時間",v.approvedAt);
 if(attempt){
  add("送出時間",attempt.started_at);
  add("光貿回覆",attempt.provider_code===null?"回覆不明，依光貿發票狀態查證":amegoCodeText(attempt.provider_code));
 }
 if(v.lastError&&!v.returnedAt&&v.executionState!=="completed"){
  const problem=describeExecutionProblem(v.lastError);add("問題原因",problem.reason);add("下一步",problem.next);
 }
 let canAcknowledgeReturn=false;
 if(v.returnCiphertext){
  const returned=JSON.parse(await decryptCompanyBusinessData(ctx.encryptionKeyHex,t.workspaceId,"invoice-void-return/"+t.applicationId,v.returnCiphertext));
  add("退回原因",returned.reason);
  add(returned.actorId==="system"?"退回者":"退回主管",returned.participant??"姓名未取得");
  add("退回時間",v.returnedAt);
  if(returned.actorId==="system"&&v.status==="approved"){
   const ack=await db.prepare(`SELECT acknowledged_at FROM allowance_return_acknowledgements WHERE operation='invoice_void' AND application_id=?1 AND workspace_id=?2`)
    .bind(t.applicationId,t.workspaceId).first<{acknowledged_at:string}>();
   add("退回確認",ack?ack.acknowledged_at+" 已確認":"待管理員確認");
   canAcknowledgeReturn=!ack&&isManager(actor);
  }
 }
 return {applicationId:t.applicationId,operation:"invoice_void" as const,status:v.returnedAt?"withdrawn":v.status,revision:v.revision,
  executionState:v.executionState,invoiceNumber:v.invoiceNumber,rows,tables:[] as unknown[],requestHash:"",officialSnapshotHash:"",
  canApprove:pending&&isManager(actor),canWithdraw:pending&&!!actor&&(isManager(actor)||actor.employeeId===v.requesterActorId),
  canAcknowledgeReturn};
}
export {invoiceVoidReturnReason};
