// Executes an approved invoice void (AMEGO f0501). Mirrors the allowance void
// coordinator: the approval is the single decision (no manager / device / card
// version re-check afterwards, only business facts); every AMEGO answer is a
// definite answer; f0501 is idempotent (3050122 = already voided) so posting
// again can never void twice. Attempts have no cap, at least 60 s apart.
import {loadAmegoCompanySettingsForGateway,amegoCredentialsForEnvironment,encryptCompanyBusinessData} from "./company-settings";
import {postInvoiceVoidOnce,readOfficialInvoiceVoidView} from "./amego-invoice-void";
import {f0501Disposition,invoiceVoidReturnText} from "./amego-allowance-codes";
import {executionError,type AllowanceExecutionEnv,type CloudExecutionResult} from "./allowance-one-shot-coordinator";
import {loadInvoiceVoid,invoiceVoidCancelReason} from "./invoice-void-requests";
import type {CloudAllowanceContext} from "./allowance-frozen-store";

const POST_SPACING_MS=60_000,REPOST_AFTER_MS=120_000;
type Target={workspaceId:string;applicationId:string};

export async function recordInvoiceVoidEvent(db:D1Database,t:Target,stage:string,requestId:string,clock:()=>Date,
 evidence:{attempt?:number;code?:number;httpStatus?:number;responseReceived?:boolean;errorCode?:string}={}){
 await db.prepare(`INSERT INTO invoice_void_events(workspace_id,application_id,stage,attempt,provider_code,http_status,
  response_received,request_id,error_code,recorded_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)`)
  .bind(t.workspaceId,t.applicationId,stage,evidence.attempt??null,evidence.code??null,evidence.httpStatus??null,
   evidence.responseReceived===undefined?null:evidence.responseReceived?1:0,requestId,evidence.errorCode??"",clock().toISOString()).run();
}
export async function saveInvoiceVoidResult(db:D1Database,t:Target,result:CloudExecutionResult,requestId:string,clock:()=>Date){
 const error=result.errorCode??"";
 await db.prepare(`UPDATE invoice_void_requests SET execution_state=?3,
  first_error=CASE WHEN first_error='' AND ?4<>'' THEN ?4 ELSE first_error END,
  last_error=?4,next_check_at=?5,request_id=?6,updated_at=?7
  WHERE workspace_id=?1 AND application_id=?2 AND returned_at IS NULL AND (execution_state<>'completed' OR ?3='completed')`)
  .bind(t.workspaceId,t.applicationId,result.executionState,error,
   new Date(clock().valueOf()+(result.executionState==="problem"?300_000:60_000)).toISOString(),requestId,clock().toISOString()).run();
 return result;
}
// 退回結案 by the system: stays in 上傳問題 until an administrator acknowledges.
export async function returnApprovedInvoiceVoid(db:D1Database,ctx:CloudAllowanceContext,t:Target,reason:string,code:string,
 requestId:string,clock:()=>Date):Promise<CloudExecutionResult>{
 const at=clock().toISOString();
 const ciphertext=await encryptCompanyBusinessData(ctx.encryptionKeyHex,t.workspaceId,"invoice-void-return/"+t.applicationId,
  JSON.stringify({reason,actorId:"system",participant:"系統（依光貿回覆）"}));
 await db.prepare(`UPDATE invoice_void_requests SET returned_at=?3,return_ciphertext=?4,execution_state='completed',
  first_error=CASE WHEN first_error='' THEN ?5 ELSE first_error END,last_error=?5,request_id=?6,updated_at=?3
  WHERE application_id=?1 AND workspace_id=?2 AND status='approved' AND returned_at IS NULL AND execution_state<>'completed'`)
  .bind(t.applicationId,t.workspaceId,at,ciphertext,code,requestId).run();
 await recordInvoiceVoidEvent(db,t,"returned_by_system",requestId,clock,{errorCode:code});
 return {applicationId:t.applicationId,executionState:"completed",errorCode:code,returned:true};
}
export function invoiceVoidReturnReason(code:string):string{
 if(code==="AMEGO_INVOICE_NOT_FOUND")return "光貿查無此發票；申請已退回結案。";
 const amego=/^AMEGO_(\d+)$/.exec(code);
 return amego?invoiceVoidReturnText(Number(amego[1]))+"；光貿未作廢這張發票，申請已退回結案。":"系統已依光貿回覆退回結案。";
}

export async function executeCloudInvoiceVoid(db:D1Database,t:Target,ctx:CloudAllowanceContext,
 transport:typeof fetch=fetch,clock:()=>Date=()=>new Date(),requestId="internal"):Promise<CloudExecutionResult>{
 const base:CloudExecutionResult={applicationId:t.applicationId,executionState:"processing"};
 const finish=(r:CloudExecutionResult)=>saveInvoiceVoidResult(db,t,r,requestId,clock);
 const giveBack=(code:string)=>returnApprovedInvoiceVoid(db,ctx,t,invoiceVoidReturnReason(code),code,requestId,clock);
 try{
  const frozen=await loadInvoiceVoid(db,t.workspaceId,t.applicationId,ctx);
  if(frozen.returnedAt)return {applicationId:t.applicationId,executionState:"completed",returned:true};
  if(frozen.status!=="approved")return base;
  if(frozen.executionState==="completed")return {applicationId:t.applicationId,executionState:"completed"};
  const company=await loadAmegoCompanySettingsForGateway(db,t.workspaceId,ctx.encryptionKeyHex);
  if(company.sellerInvoice!==frozen.sellerInvoice)throw new Error("INVOICE_VOID_COMPANY_CHANGED");
  const credentials=amegoCredentialsForEnvironment(company,ctx.environment);
  const query={...credentials,sellerInvoice:credentials.sellerInvoice,originalInvoiceNumber:frozen.invoiceNumber};
  // AMEGO's own state of the invoice decides what happens next.
  const follow=async():Promise<CloudExecutionResult|null>=>{
   const view=await readOfficialInvoiceVoidView(query,transport,clock);
   if(view.state==="voided"){await recordInvoiceVoidEvent(db,t,"official_voided",requestId,clock,{responseReceived:true});return finish({...base,executionState:"completed"});}
   // AMEGO took the void, but the upload to the MOF platform failed: upload problem.
   if(view.state==="upload_failed")return finish({...base,executionState:"problem",errorCode:"AMEGO_UPLOAD_FAILED"});
   if(view.state==="not_found")return giveBack("AMEGO_INVOICE_NOT_FOUND");
   if(view.state==="pending")return finish(base);
   if(view.state==="unrecognized")return finish({...base,executionState:"problem",errorCode:"AMEGO_STATUS_"+view.status});
   return null; // still issued
  };
  const before=await follow();
  if(before)return before;
  const last=await db.prepare(`SELECT a.attempt,a.started_at,a.provider_code FROM invoice_void_attempts a WHERE a.application_id=?1
   ORDER BY a.attempt DESC LIMIT 1`).bind(t.applicationId).first<{attempt:number;started_at:string;provider_code:number|null}>();
  if(last){
   const elapsed=clock().valueOf()-Date.parse(last.started_at);
   const definite=last.provider_code!==null&&["retry","configuration"].includes(f0501Disposition(last.provider_code));
   // Post again when AMEGO said "not now" or the last post is old enough to have landed.
   if(elapsed<POST_SPACING_MS||(!definite&&elapsed<REPOST_AFTER_MS))return finish(base);
  }
  const attempt=(last?.attempt??0)+1,at=clock().toISOString();
  try{
   const saved=await db.prepare(`INSERT INTO invoice_void_attempts(application_id,attempt,started_at)
    SELECT ?1,?2,?3 WHERE COALESCE((SELECT MAX(attempt) FROM invoice_void_attempts WHERE application_id=?1),0)=?2-1`)
    .bind(t.applicationId,attempt,at).run();
   if(!Number.isSafeInteger(saved.meta.changes)||saved.meta.changes<=0)return finish(base);
  }catch(error){
   // Another worker holds this attempt or the 60 s spacing: nothing is posted.
   if(error instanceof Error&&/INVOICE_VOID_ATTEMPT_INVALID|UNIQUE constraint/.test(error.message))return finish(base);
   throw error;
  }
  await recordInvoiceVoidEvent(db,t,"send_started",requestId,clock,{attempt,responseReceived:false});
  const sent=await postInvoiceVoidOnce({sellerInvoice:credentials.sellerInvoice,appKey:credentials.appKey,
   invoiceNumber:frozen.invoiceNumber,reason:invoiceVoidCancelReason(frozen)},transport,clock,
   httpStatus=>recordInvoiceVoidEvent(db,t,"http_response",requestId,clock,{attempt,httpStatus,responseReceived:true}));
  const code="code" in sent?sent.code:undefined;
  if(code!==undefined)await db.prepare(`UPDATE invoice_void_attempts SET response_received=1,provider_code=?3
   WHERE application_id=?1 AND attempt=?2 AND response_received=0`).bind(t.applicationId,attempt,code).run();
  await recordInvoiceVoidEvent(db,t,"send_response",requestId,clock,{attempt,code,responseReceived:code!==undefined});
  const disposition=code===undefined?"unknown":f0501Disposition(code);
  if(disposition==="already_voided")return finish({...base,executionState:"completed"});
  if(disposition==="returned")return giveBack("AMEGO_"+code);
  if(disposition==="configuration")return finish({...base,executionState:"problem",errorCode:"AMEGO_"+code});
  if(disposition==="retry"||disposition==="wait")return finish({...base,errorCode:"AMEGO_"+code});
  // accepted or unknown: AMEGO's invoice state decides.
  return (await follow())??finish(base);
 }catch(error){
  const errorCode=executionError(error);
  try{await recordInvoiceVoidEvent(db,t,"execution_failed",requestId,clock,{errorCode});}catch{/* diagnostic only */}
  return finish({applicationId:t.applicationId,executionState:"problem",errorCode});
 }
}

// Driven by the existing Device/runtime sync (same schedule as the allowance
// owners): at most 10 due approved requests per round.
export async function resumeApprovedInvoiceVoids(env:AllowanceExecutionEnv,workspaceId:string,
 transport:typeof fetch=fetch,clock:()=>Date=()=>new Date()){
 if(env.ALLOWANCE_API_ENABLED!=="true"||Number(env.SCHEMA_VERSION)<24||!env.COMPANY_SETTINGS_KEY_HEX)return;
 const rows=await (env as unknown as {DB:D1Database}).DB.prepare(`SELECT application_id,environment FROM invoice_void_requests
  WHERE workspace_id=?1 AND status='approved' AND returned_at IS NULL AND execution_state<>'completed' AND next_check_at<=?2
  ORDER BY next_check_at,application_id LIMIT 10`).bind(workspaceId,clock().toISOString())
  .all<{application_id:string;environment:"test"|"production"}>();
 for(const row of rows.results){
  if(row.environment!=="test"&&row.environment!=="production")continue;
  await executeCloudInvoiceVoid((env as unknown as {DB:D1Database}).DB,{workspaceId,applicationId:row.application_id},
   {environment:row.environment,encryptionKeyHex:env.COMPANY_SETTINGS_KEY_HEX},transport,clock,"resume-"+crypto.randomUUID());
 }
}
