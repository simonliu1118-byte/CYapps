// The existing Cloud issue owner: approved request -> allocation -> POST ->
// original-number reconciliation.
// - An approved request is ONE business decision. Execution never re-checks the
//   approving manager, device or AMEGO card version (only the seller must match).
// - Every documented AMEGO code is a definite answer (amego-allowance-codes.ts):
//   a refused request is returned and closed; a temporary refusal is retried.
// - The SAME number may be posted again after an unknown result: AMEGO refuses a
//   duplicate number (4040161), so a re-post can never create a second allowance.
import {claimCloudAllowanceOneShotSending,type CloudAllowanceSendingTarget} from "./allowance-sending-claim";
import {loadEncryptedCloudAllowance,type AllowanceActorSource,type CloudAllowanceContext,type StoredCloudAllowance} from "./allowance-frozen-store";
import {loadAmegoCompanySettingsForGateway,amegoCredentialsForEnvironment,encryptCompanyBusinessData} from "./company-settings";
import {postNumberedAllowanceOnce,type OneShotAllowanceOutcome} from "./amego-allowance-issue";
import {queryFrozenAllowanceByOriginalNumber} from "./amego-allowance-exact-readback";
import {readOfficialAllowanceVoidStatus} from "./amego-allowance-status";
import {reserveApprovedCloudAllowanceNumber} from "./allowance-number-reservation";
import {g0401Disposition,amegoCodeText} from "./amego-allowance-codes";
import type {CyIdEnv} from "./cyid";
import {executeCloudVoidOnce} from "./allowance-void-one-shot-coordinator";

export interface CloudExecutionResult {
 applicationId:string;executionState:"processing"|"completed"|"problem";
 allowanceNumber?:string;ledgerStatus?:string;errorCode?:string;
 // The approved request was returned and closed (AMEGO refused it, or nothing
 // can be allowed any more). Its own row already holds the final state.
 returned?:boolean;
}
export interface AllowanceExecutionEnv extends CyIdEnv {
 SCHEMA_VERSION:string;COMPANY_SETTINGS_KEY_HEX?:string;
 ALLOWANCE_API_ENABLED?:string;ALLOWANCE_G0401_SEND_ENABLED?:string;
 ALLOWANCE_G0501_SEND_ENABLED?:string;
}
export async function recordExecutionEvent(db:D1Database,t:{workspaceId:string;applicationId:string},
 operation:"issue"|"void",stage:string,requestId:string,clock:()=>Date,
 evidence:{attempt?:number;code?:number;httpStatus?:number;responseReceived?:boolean;errorCode?:string}={}){
 await db.prepare(`INSERT INTO allowance_execution_events
  (workspace_id,application_id,operation,stage,attempt,provider_code,http_status,
   response_received,request_id,error_code,recorded_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)`)
 .bind(t.workspaceId,t.applicationId,operation,stage,evidence.attempt??null,evidence.code??null,
  evidence.httpStatus??null,evidence.responseReceived===undefined?null:evidence.responseReceived?1:0,
  requestId,evidence.errorCode??"",clock().toISOString()).run();
}
async function writeExecutionResult(db:D1Database,t:{workspaceId:string;applicationId:string},
 operation:"issue"|"void",result:CloudExecutionResult,requestId:string,clock:()=>Date,pendingRevision?:number){
 const table=operation==="issue"?"allowance_applications":"allowance_void_requests";
 const error=result.errorCode??"";
 // A failed approval attempt may record a problem only while its own
 // revision is still pending. A concurrent winner owns execution state.
 const approvals=operation==="issue"?"allowance_execution_approvals":"allowance_void_approvals";
 const pendingFence=pendingRevision===undefined?"":`
  AND status IN (${operation==="issue"?"'open','review'":"'open'"}) AND revision=?7
  AND NOT EXISTS(SELECT 1 FROM ${approvals} g WHERE g.application_id=?2)`;
 return db.prepare(`UPDATE ${table} SET execution_state=?3,
  first_error=CASE WHEN first_error='' AND ?4<>'' THEN ?4 ELSE first_error END,
  last_error=?4,next_check_at=?5,request_id=?6 WHERE workspace_id=?1 AND application_id=?2 AND (execution_state<>'completed' OR ?3='completed')${pendingFence}`)
 .bind(t.workspaceId,t.applicationId,result.executionState,error,
  new Date(clock().valueOf()+(result.executionState==="problem"?300_000:60_000)).toISOString(),requestId,
  ...(pendingRevision===undefined?[]:[pendingRevision])).run();
}
export async function saveExecutionResult(db:D1Database,t:{workspaceId:string;applicationId:string},
 operation:"issue"|"void",result:CloudExecutionResult,requestId:string,clock:()=>Date){
 await writeExecutionResult(db,t,operation,result,requestId,clock);
 return result;
}
export async function savePendingApprovalFailure(db:D1Database,
 t:{workspaceId:string;applicationId:string;expectedRevision:number},operation:"issue"|"void",
 code:string,requestId:string,clock:()=>Date){
 const saved=await writeExecutionResult(db,t,operation,{applicationId:t.applicationId,executionState:"problem",errorCode:code},
  requestId,clock,t.expectedRevision);
 return saved.meta.changes===1;
}
export function executionError(error:unknown):string{
 const code=error instanceof Error?error.message:"ALLOWANCE_EXECUTION_FAILED";
 // Transport/SQL exception text may carry private payloads. Stable codes only.
 return /^[A-Z][A-Z0-9_]{2,100}$/.test(code)?code:"ALLOWANCE_EXECUTION_OR_STORAGE_FAILED";
}
// The persisted grant was written only after a live manager authentication;
// it is the authority for this ONE operation. A later password, profile, role
// or device change does not undo an approval already made, so execution does
// not consult CYID again. Scope still pins the exact workspace/operation.
export function approvedExecutionAuthority(_env:AllowanceExecutionEnv,workspaceId:string,
 snapshot:string|null,managerActorId:string,
 operation:{applicationId:string;operation:"issue"|"void"}):AllowanceActorSource{
 let workspaceRole:"ADMIN"|"SUPER_ADMIN"="ADMIN";
 if(snapshot){try{if((JSON.parse(snapshot) as Record<string,unknown>).workspaceRole==="SUPER_ADMIN")workspaceRole="SUPER_ADMIN";}catch{/* role label only */}}
 return {approvedOperation:{workspaceId,...operation},
  revalidate:async()=>({workspaceId,employeeId:managerActorId,workspaceRole})};
}
const SYSTEM_PARTICIPANT="系統（依光貿回覆）";
// Returned-and-closed: the same terminal state as a manager's return. Allowed
// by schema24 only while no allowance number exists at AMEGO for this request.
export async function returnApprovedRequest(db:D1Database,ctx:CloudAllowanceContext,
 t:{workspaceId:string;applicationId:string},operation:"issue"|"void",reason:string,code:string,
 requestId:string,clock:()=>Date):Promise<CloudExecutionResult>{
 const at=clock().toISOString();
 const ciphertext=await encryptCompanyBusinessData(ctx.encryptionKeyHex,t.workspaceId,
  "allowance-return/"+operation+"/"+t.applicationId,JSON.stringify({reason,actorId:"system",participant:SYSTEM_PARTICIPANT}));
 const sql=operation==="issue"?
  `UPDATE allowance_applications SET status='withdrawn',revision=revision+1,manager_actor_id=NULL,actor_id='system',
    updated_at=?3,returned_at=?3,return_ciphertext=?4,execution_state='completed',
    first_error=CASE WHEN first_error='' THEN ?5 ELSE first_error END,last_error=?5,request_id=?6
    WHERE application_id=?1 AND workspace_id=?2 AND status='approved' AND returned_at IS NULL`:
  `UPDATE allowance_void_requests SET returned_at=?3,return_ciphertext=?4,execution_state='completed',
    first_error=CASE WHEN first_error='' THEN ?5 ELSE first_error END,last_error=?5,request_id=?6
    WHERE application_id=?1 AND workspace_id=?2 AND status='approved' AND returned_at IS NULL`;
 await db.prepare(sql).bind(t.applicationId,t.workspaceId,at,ciphertext,code,requestId).run();
 await recordExecutionEvent(db,t,operation,"returned_by_system",requestId,clock,{errorCode:code});
 return {applicationId:t.applicationId,executionState:"completed",errorCode:code,returned:true};
}
// Proof codes that make THIS request impossible for good (before any POST).
export const TERMINAL_PROOF:Record<string,string>={
 ALLOWANCE_OFFICIAL_PROOF_INVOICE_CANCELLED:"原發票已在光貿作廢，無法再開立折讓；申請已退回結案，未開立折讓。",
 ALLOWANCE_OFFICIAL_PROOF_EXCEEDS_OFFICIAL_REMAINING:"原發票在光貿的可折餘額已不足本次申請；申請已退回結案，未開立折讓。",
};
// The reason text of a system return, rebuilt from the stored code.
export function systemReturnReason(code:string):string{
 if(TERMINAL_PROOF[code])return TERMINAL_PROOF[code];
 if(code==="ALLOWANCE_VOIDED_AT_PROVIDER")return "光貿端已將此折讓單作廢，本申請已退回結案。";
 if(code==="AMEGO_ALLOWANCE_NOT_FOUND")return "光貿查無此折讓單，無法作廢；申請已退回結案。";
 const amego=/^AMEGO_(\d+)$/.exec(code);
 return amego?amegoCodeText(Number(amego[1]))+"；光貿未處理這筆申請，已退回結案。":"系統已依光貿回覆退回結案。";
}
interface SentLedger {ledgerId:string;allowanceNumber:string;attempt:number}
type IssueTarget={workspaceId:string;applicationId:string;deviceId:string;expectedRevision:number};
async function confirmLedger(db:D1Database,t:IssueTarget,ledger:SentLedger,actorId:string,
 officialSnapshotHash:string,requestId:string,clock:()=>Date):Promise<CloudExecutionResult>{
 const at=clock().toISOString();
 // Evidence commits with confirmation. A failed transaction stays sending.
 const rows=await db.batch([
  db.prepare(`INSERT INTO allowance_reconciliation_checks
   (check_id,ledger_id,application_id,workspace_id,allowance_number,official_snapshot_hash,
    checked_by_device_id,checked_by_actor_id,checked_at)
   VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)`)
   .bind("chk_"+crypto.randomUUID(),ledger.ledgerId,t.applicationId,t.workspaceId,ledger.allowanceNumber,
    officialSnapshotHash,t.deviceId,actorId,at),
  db.prepare(`UPDATE allowance_number_ledger SET status='confirmed',updated_at=?2
    WHERE ledger_id=?1 AND status='sending'`).bind(ledger.ledgerId,at)
 ]);
 if(rows.some(r=>(!Number.isSafeInteger(r.meta.changes)||r.meta.changes<=0)))throw new Error("ALLOWANCE_CONFIRMATION_SAVE_FAILED");
 await recordExecutionEvent(db,t,"issue","official_confirmed",requestId,clock,{responseReceived:true});
 return {applicationId:t.applicationId,executionState:"completed",allowanceNumber:ledger.allowanceNumber,ledgerStatus:"confirmed"};
}
async function recordProviderOutcome(db:D1Database,t:IssueTarget,ledger:SentLedger,
 outcome:"rejected"|"voided_at_provider",code:number|null,clock:()=>Date){
 await db.prepare(`INSERT INTO allowance_provider_outcomes(ledger_id,application_id,outcome,provider_code,recorded_at)
  SELECT ?1,?2,?3,?4,?5 WHERE NOT EXISTS(SELECT 1 FROM allowance_provider_outcomes WHERE ledger_id=?1)`)
  .bind(ledger.ledgerId,t.applicationId,outcome,code,clock().toISOString()).run();
}
// Was any earlier POST of this exact ledger attempt possibly accepted? Then a
// 4040161 on a later POST may be our own allowance and must be read back,
// never treated as someone else's number.
async function earlierPostUncertain(db:D1Database,t:IssueTarget,attempt:number):Promise<boolean>{
 const row=await db.prepare(`SELECT
   SUM(CASE WHEN stage IN ('send_prepared','resend_prepared') THEN 1 ELSE 0 END) AS prepared,
   SUM(CASE WHEN stage='send_response' THEN 1 ELSE 0 END) AS responses,
   SUM(CASE WHEN stage='send_response' AND (provider_code IS NULL OR provider_code=0) THEN 1 ELSE 0 END) AS uncertain
  FROM allowance_execution_events WHERE workspace_id=?1 AND application_id=?2 AND operation='issue'
   AND (attempt=?3 OR attempt IS NULL)`).bind(t.workspaceId,t.applicationId,attempt)
  .first<{prepared:number|null;responses:number|null;uncertain:number|null}>();
 return !!row&&((row.uncertain??0)>0||(row.prepared??0)>(row.responses??0));
}
async function postOnce(db:D1Database,t:IssueTarget,ledger:SentLedger,frozen:StoredCloudAllowance,
 credentials:{sellerInvoice:string;appKey:string},transport:typeof fetch,clock:()=>Date,requestId:string,repost:boolean){
 await recordExecutionEvent(db,t,"issue",repost?"resend_prepared":"send_prepared",requestId,clock,{attempt:ledger.attempt,responseReceived:false});
 const sent=await postNumberedAllowanceOnce({...credentials,allowanceNumber:ledger.allowanceNumber,
  allowanceDay:frozen.allowanceDay,unnumberedTemplateJson:frozen.unnumberedTemplateJson},transport,clock,
  httpStatus=>recordExecutionEvent(db,t,"issue","http_response",requestId,clock,{attempt:ledger.attempt,httpStatus,responseReceived:true}));
 await recordExecutionEvent(db,t,"issue","send_response",requestId,clock,
  {attempt:ledger.attempt,responseReceived:sent.kind!=="unknown_result",code:"code" in sent?sent.code:undefined});
 return sent;
}
interface IssueContext {
 db:D1Database;t:IssueTarget;ctx:CloudAllowanceContext;authority:AllowanceActorSource;
 transport:typeof fetch;clock:()=>Date;requestId:string;
}
async function loadSendContext(c:IssueContext,approvedRequest?:StoredCloudAllowance){
 const frozen=approvedRequest??await loadEncryptedCloudAllowance(c.db,c.t,c.ctx,c.authority);
 const company=await loadAmegoCompanySettingsForGateway(c.db,c.t.workspaceId,c.ctx.encryptionKeyHex);
 if(company.sellerInvoice!==frozen.sellerInvoice)throw new Error("ALLOWANCE_COMPANY_CHANGED");
 return {frozen,credentials:amegoCredentialsForEnvironment(company,c.ctx.environment)};
}
async function settleResponse(c:IssueContext,ledger:SentLedger,frozen:StoredCloudAllowance,
 credentials:{sellerInvoice:string;appKey:string},sent:OneShotAllowanceOutcome,uncertainBefore:boolean):Promise<CloudExecutionResult>{
 const base={applicationId:c.t.applicationId,allowanceNumber:ledger.allowanceNumber,ledgerStatus:"sending"};
 if(sent.kind==="unknown_result")return followSentNumber(c,ledger,frozen,false);
 const disposition=g0401Disposition(sent.code);
 if(disposition==="accepted")return followSentNumber(c,ledger,frozen,false);
 if(disposition==="collision"){
  // Our own earlier POST may have created this number: read it back instead.
  if(uncertainBefore)return followSentNumber(c,ledger,frozen,false);
  const at=c.clock().toISOString();
  const rows=await c.db.batch([
   c.db.prepare(`UPDATE allowance_number_ledger SET status='occupied_external',collision_code=?2,updated_at=?3
    WHERE ledger_id=?1 AND status='sending'`).bind(ledger.ledgerId,sent.code,at),
   c.db.prepare(`INSERT INTO allowance_number_rejections(ledger_id,provider_code,recorded_at) VALUES(?1,?2,?3)`)
    .bind(ledger.ledgerId,sent.code,at)
  ]);
  if(rows.some(r=>(!Number.isSafeInteger(r.meta.changes)||r.meta.changes<=0)))throw new Error("ALLOWANCE_REJECTION_SAVE_FAILED");
  return {...base,executionState:"processing",ledgerStatus:"occupied_external"};
 }
 // Nothing was created. Temporary/configuration answers retry the same number.
 if(disposition==="retry")return {...base,executionState:"processing",errorCode:"AMEGO_"+sent.code};
 if(disposition==="configuration")return {...base,executionState:"problem",errorCode:"AMEGO_"+sent.code};
 await recordProviderOutcome(c.db,c.t,ledger,"rejected",sent.code,c.clock);
 return returnApprovedRequest(c.db,c.ctx,c.t,"issue",
  amegoCodeText(sent.code)+"；光貿未開立折讓，申請已退回結案。","AMEGO_"+sent.code,c.requestId,c.clock);
}
// Follow a number that was posted: AMEGO's own status decides what happened.
async function followSentNumber(c:IssueContext,ledger:SentLedger,frozen:StoredCloudAllowance,allowRepost:boolean):Promise<CloudExecutionResult>{
 const {credentials}=await loadSendContext(c,frozen);
 const base={applicationId:c.t.applicationId,allowanceNumber:ledger.allowanceNumber,ledgerStatus:"sending"};
 const status=await readOfficialAllowanceVoidStatus({...credentials,allowanceNumber:ledger.allowanceNumber},c.transport,c.clock);
 if(status.type==="D0401"&&[1,2,3,31,32].includes(status.uploadStatus))return {...base,executionState:"processing"};
 // AMEGO accepted the allowance but its upload to the MOF platform failed.
 // Kept as an upload problem; ordinary checks continue until AMEGO shows 99.
 if(status.uploadStatus===91)return {...base,executionState:"problem",errorCode:"AMEGO_UPLOAD_FAILED"};
 if(status.type==="D0501"){
  if(status.uploadStatus!==99)return {...base,executionState:"processing"};
  await recordProviderOutcome(c.db,c.t,ledger,"voided_at_provider",null,c.clock);
  return returnApprovedRequest(c.db,c.ctx,c.t,"issue",
   "光貿端已將此折讓單作廢，本申請已退回結案。","ALLOWANCE_VOIDED_AT_PROVIDER",c.requestId,c.clock);
 }
 if(status.type==="D0401"&&status.uploadStatus===99){
  let matching;
  try{
   matching=await queryFrozenAllowanceByOriginalNumber({...credentials,allowanceNumber:ledger.allowanceNumber,
    allowanceDay:frozen.allowanceDay,unnumberedTemplateJson:frozen.unnumberedTemplateJson},c.transport,c.clock);
  }catch(error){
   const code=executionError(error);
   if(/MISMATCH$/.test(code))return {...base,executionState:"problem",errorCode:"ALLOWANCE_NUMBER_CONTENT_MISMATCH"};
   throw error;
  }
  if(matching.kind==="pending_official")return {...base,executionState:"processing"};
  const actor=await c.authority.revalidate();if(!actor)throw new Error("APPROVAL_AUTHORITY_REVOKED");
  return confirmLedger(c.db,c.t,ledger,actor.employeeId,matching.officialSnapshotHash,c.requestId,c.clock);
 }
 if(status.type!=="NOT_FOUND")return {...base,executionState:"problem",errorCode:"AMEGO_STATUS_"+status.type};
 // AMEGO has no such number. Post the same number again when the last answer
 // was a definite "not created", or the last post is old enough to have landed.
 const last=await c.db.prepare(`SELECT stage,provider_code,recorded_at FROM allowance_execution_events
  WHERE workspace_id=?1 AND application_id=?2 AND operation='issue'
   AND stage IN ('send_prepared','resend_prepared','send_response') AND (attempt=?3 OR attempt IS NULL)
  ORDER BY event_id DESC LIMIT 1`).bind(c.t.workspaceId,c.t.applicationId,ledger.attempt)
  .first<{stage:string;provider_code:number|null;recorded_at:string}>();
 const definiteNotCreated=last?.stage==="send_response"&&last.provider_code!==null&&
  ["retry","configuration"].includes(g0401Disposition(last.provider_code));
 const quietMs=last?c.clock().valueOf()-Date.parse(last.recorded_at):Infinity;
 if(!allowRepost||(!definiteNotCreated&&!(quietMs>=REPOST_AFTER_MS)))return {...base,executionState:"processing"};
 const uncertainBefore=await earlierPostUncertain(c.db,c.t,ledger.attempt);
 const sent=await postOnce(c.db,c.t,ledger,frozen,credentials,c.transport,c.clock,c.requestId,true);
 return settleResponse(c,ledger,frozen,credentials,sent,uncertainBefore);
}
const REPOST_AFTER_MS=120_000;
export async function executeCloudAllowanceExactlyOnce(db:D1Database,t:CloudAllowanceSendingTarget,
 ctx:CloudAllowanceContext,authority:AllowanceActorSource,transport:typeof fetch=fetch,
 clock:()=>Date=()=>new Date(),requestId="internal"):Promise<CloudExecutionResult>{
 // The claim already verified and decrypted this exact immutable request and
 // proved the official remaining amount still covers it.
 const claim=await claimCloudAllowanceOneShotSending(db,t,ctx,authority,transport,clock);
 const ledgerRow=await db.prepare(`SELECT attempt FROM allowance_number_ledger WHERE ledger_id=?1`).bind(t.ledgerId).first<{attempt:number}>();
 if(!ledgerRow)throw new Error("ALLOWANCE_LEDGER_UNAVAILABLE");
 const c:IssueContext={db,t,ctx,authority,transport,clock,requestId};
 const ledger={ledgerId:t.ledgerId,allowanceNumber:t.allowanceNumber,attempt:ledgerRow.attempt};
 const {frozen,credentials}=await loadSendContext(c,claim.approvedRequest);
 const sent=await postOnce(db,t,ledger,frozen,credentials,transport,clock,requestId,false);
 return settleResponse(c,ledger,frozen,credentials,sent,false);
}
export async function executeApprovedCloudAllowance(db:D1Database,
 t:IssueTarget,ctx:CloudAllowanceContext,
 authority:AllowanceActorSource,transport:typeof fetch=fetch,clock:()=>Date=()=>new Date(),requestId="internal"){
 const scope=authority.approvedOperation;
 if(scope&&(scope.workspaceId!==t.workspaceId||scope.applicationId!==t.applicationId||scope.operation!=="issue"))
  throw new Error("APPROVED_OPERATION_SCOPE_MISMATCH");
 const c:IssueContext={db,t,ctx,authority,transport,clock,requestId};
 try{
  for(;;){
   const latest=await db.prepare(`SELECT l.ledger_id,l.allowance_number,l.status,l.attempt,o.outcome,o.provider_code
    FROM allowance_number_ledger l LEFT JOIN allowance_provider_outcomes o ON o.ledger_id=l.ledger_id
    WHERE l.workspace_id=?1 AND l.application_id=?2 ORDER BY l.attempt DESC LIMIT 1`)
    .bind(t.workspaceId,t.applicationId).first<{ledger_id:string;allowance_number:string;status:string;attempt:number;outcome:string|null;provider_code:number|null}>();
   let result:CloudExecutionResult;
   if(latest?.status==="confirmed")result={applicationId:t.applicationId,executionState:"completed",allowanceNumber:latest.allowance_number,ledgerStatus:"confirmed"};
   else if(latest?.status==="sending"&&latest.outcome){
    // The outcome was recorded but the return did not commit: finish it.
    return await returnApprovedRequest(db,ctx,t,"issue",latest.outcome==="voided_at_provider"?
     "光貿端已將此折讓單作廢，本申請已退回結案。":amegoCodeText(latest.provider_code??0)+"；光貿未開立折讓，申請已退回結案。",
     latest.outcome==="voided_at_provider"?"ALLOWANCE_VOIDED_AT_PROVIDER":"AMEGO_"+latest.provider_code,requestId,clock);
   }
   else if(latest?.status==="sending"){
    const ledger={ledgerId:latest.ledger_id,allowanceNumber:latest.allowance_number,attempt:latest.attempt};
    const {frozen}=await loadSendContext(c);
    result=await followSentNumber(c,ledger,frozen,true);
   }
   else{
    const reserved=await reserveApprovedCloudAllowanceNumber(db,t,ctx,authority,clock);
    result=await executeCloudAllowanceExactlyOnce(db,{...t,ledgerId:reserved.ledgerId,allowanceNumber:reserved.allowanceNumber},ctx,authority,transport,clock,requestId);
   }
   if(result.ledgerStatus==="occupied_external")continue; // explicit rejection, no count cap
   if(result.returned)return result;
   return await saveExecutionResult(db,t,"issue",result,requestId,clock);
  }
 }catch(error){
  const errorCode=executionError(error);
  await recordExecutionEvent(db,t,"issue","execution_failed",requestId,clock,{errorCode});
  const terminal=TERMINAL_PROOF[errorCode];
  if(terminal){
   try{return await returnApprovedRequest(db,ctx,t,"issue",terminal,errorCode,requestId,clock);}
   catch(returnError){console.warn("ALLOWANCE_SYSTEM_RETURN_FAILED",executionError(returnError));}
  }
  return await saveExecutionResult(db,t,"issue",{applicationId:t.applicationId,executionState:"problem",errorCode},requestId,clock);
 }
}
// Driven by the existing Device/runtime sync; no second scheduler or queue.
export async function resumeApprovedCloudAllowances(env:AllowanceExecutionEnv,workspaceId:string,
 transport:typeof fetch=fetch,clock:()=>Date=()=>new Date()){
 if(env.ALLOWANCE_API_ENABLED!=="true"||Number(env.SCHEMA_VERSION)<24||!env.COMPANY_SETTINGS_KEY_HEX)return;
 const at=clock().toISOString();
 for(const operation of ["issue","void"] as const){
  if((operation==="issue"?env.ALLOWANCE_G0401_SEND_ENABLED:env.ALLOWANCE_G0501_SEND_ENABLED)!=="true")continue;
  const table=operation==="issue"?"allowance_applications":"allowance_void_requests";
  const grants=operation==="issue"?"allowance_execution_approvals":"allowance_void_approvals";
  const rows=await env.DB.prepare(`SELECT a.application_id,a.environment,a.revision,g.manager_device_id,g.manager_actor_id,g.authority_snapshot
   FROM ${table} a JOIN ${grants} g ON g.application_id=a.application_id
   WHERE a.workspace_id=?1 AND a.status='approved' AND a.returned_at IS NULL AND a.execution_state<>'completed' AND a.next_check_at<=?2
   ORDER BY a.next_check_at,a.application_id LIMIT 10`).bind(workspaceId,at)
   .all<{application_id:string;environment:"test"|"production";revision:number;manager_device_id:string;manager_actor_id:string;authority_snapshot:string|null}>();
  for(const row of rows.results){
   if(row.environment!=="test"&&row.environment!=="production")throw new Error("ALLOWANCE_ENVIRONMENT_INVALID");
   const ctx:CloudAllowanceContext={environment:row.environment,encryptionKeyHex:env.COMPANY_SETTINGS_KEY_HEX};
   const authority=approvedExecutionAuthority(env,workspaceId,row.authority_snapshot,row.manager_actor_id,{applicationId:row.application_id,operation});
   const target={workspaceId,applicationId:row.application_id,deviceId:row.manager_device_id,expectedRevision:row.revision};
   const requestId="resume-"+crypto.randomUUID();
   if(operation==="issue")await executeApprovedCloudAllowance(env.DB,target,ctx,authority,transport,clock,requestId);
   else await executeCloudVoidOnce(env.DB,{...target,expectedRevision:2},ctx,authority,transport,clock,true,requestId);
  }
 }
}
