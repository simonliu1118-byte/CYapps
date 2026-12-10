// Existing Cloud void owner. One original-number claim, evidenced attempts and
// official readback. An approved void is ONE decision: no re-check of the
// approving manager, device or AMEGO card version (the seller must match).
// Same-number g0501 retries are idempotent (4050132 = already voided), so there
// is no attempt cap; a definite AMEGO refusal returns and closes the request.
import {loadCloudAllowanceVoidForManager} from "./allowance-void-applications";
import {loadAmegoCompanySettingsForGateway,amegoCredentialsForEnvironment} from "./company-settings";
import {postAllowanceVoidOnce} from "./amego-allowance-void";
import {readOfficialAllowanceVoidStatus} from "./amego-allowance-status";
import {g0501Disposition,amegoCodeText} from "./amego-allowance-codes";
import {recordExecutionEvent,saveExecutionResult,executionError,returnApprovedRequest,type CloudExecutionResult} from "./allowance-one-shot-coordinator";
import type {AllowanceActorSource,CloudAllowanceContext} from "./allowance-frozen-store";
export interface VoidOnceTarget {
 workspaceId:string;applicationId:string;deviceId:string;expectedRevision:2;
}
export async function executeCloudVoidOnce(db:D1Database,t:VoidOnceTarget,ctx:CloudAllowanceContext,
 authority:AllowanceActorSource,transport:typeof fetch=fetch,clock:()=>Date=()=>new Date(),
 enabled=false,requestId="internal"):Promise<CloudExecutionResult>{
 const scope=authority.approvedOperation;
 if(scope&&(scope.workspaceId!==t.workspaceId||scope.applicationId!==t.applicationId||scope.operation!=="void"))
  throw new Error("APPROVED_OPERATION_SCOPE_MISMATCH");
 if(!enabled)throw new Error("VOID_EXEC_SEND_DISABLED");
 const finish=(result:CloudExecutionResult)=>saveExecutionResult(db,t,"void",result,requestId,clock);
 const giveBack=(reason:string,code:string)=>returnApprovedRequest(db,ctx,t,"void",reason,code,requestId,clock);
 try{
  const actor=await authority.revalidate();
  if(!actor||!["ADMIN","SUPER_ADMIN"].includes(actor.workspaceRole))throw new Error("VOID_EXEC_AUTH_REQUIRED");
  const frozen=await loadCloudAllowanceVoidForManager(db,t,ctx,authority);
  // A returned-and-closed void keeps status 'approved'; it must never post again.
  const closed=await db.prepare(`SELECT returned_at FROM allowance_void_requests WHERE application_id=?1 AND workspace_id=?2`)
   .bind(t.applicationId,t.workspaceId).first<{returned_at:string|null}>();
  if(closed?.returned_at)return {applicationId:t.applicationId,executionState:"completed",returned:true};
  const grant=await db.prepare(`SELECT request_hash,official_snapshot_hash,manager_actor_id,manager_device_id
   FROM allowance_void_approvals WHERE application_id=?1 AND workspace_id=?2`)
   .bind(t.applicationId,t.workspaceId).first<{request_hash:string;official_snapshot_hash:string;manager_actor_id:string;manager_device_id:string}>();
  if(frozen.status!=="approved"||frozen.revision!==2||!grant||grant.request_hash!==frozen.requestHash||
    grant.manager_actor_id!==actor.employeeId||grant.manager_device_id!==t.deviceId)
   throw new Error("VOID_EXEC_APPROVAL_CHANGED");
  const company=await loadAmegoCompanySettingsForGateway(db,t.workspaceId,ctx.encryptionKeyHex);
  if(company.sellerInvoice!==frozen.sellerInvoice)throw new Error("VOID_EXEC_COMPANY_CHANGED");
  const input={...amegoCredentialsForEnvironment(company,ctx.environment),allowanceNumber:frozen.allowanceNumber};
  const result={applicationId:t.applicationId,allowanceNumber:frozen.allowanceNumber};
  const prior=await db.prepare(`SELECT application_id FROM allowance_void_send_claims WHERE application_id=?1 AND workspace_id=?2`)
   .bind(t.applicationId,t.workspaceId).first();
  let claimed=!!prior;
  async function claim(){
   if(claimed)return;
   const r=await db.prepare(`INSERT INTO allowance_void_send_claims
    (application_id,workspace_id,environment,seller_invoice,allowance_fingerprint,request_hash,
     official_snapshot_hash,manager_actor_id,manager_device_id,claimed_at)
    SELECT r.application_id,r.workspace_id,r.environment,r.seller_invoice,r.allowance_fingerprint,
     r.request_hash,?3,?4,?5,?6 FROM allowance_void_requests r
    WHERE r.application_id=?1 AND r.workspace_id=?2 AND r.status='approved' AND r.returned_at IS NULL AND r.request_hash=?7
     AND NOT EXISTS(SELECT 1 FROM allowance_void_send_claims c WHERE c.application_id=r.application_id)`)
    .bind(t.applicationId,t.workspaceId,grant!.official_snapshot_hash,actor!.employeeId,t.deviceId,
     clock().toISOString(),frozen.requestHash).run();
   if((!Number.isSafeInteger(r.meta.changes)||r.meta.changes<=0))throw new Error("VOID_EXEC_CLAIM_UNCONFIRMED_NO_POST");
   claimed=true;
  }
  async function complete(hash:string){
   await claim();
   await db.prepare(`INSERT INTO allowance_void_audit
    (application_id,workspace_id,kind,evidence_hash,actor_id,device_id,recorded_at)
    VALUES(?1,?2,'official_void_observed_unattributed',?3,?4,?5,?6)`)
    .bind(t.applicationId,t.workspaceId,hash,actor!.employeeId,t.deviceId,clock().toISOString()).run();
   return finish({...result,executionState:"completed"});
  }
  // AMEGO's own status of this allowance number decides what happens next.
  async function follow(){
   const status=await readOfficialAllowanceVoidStatus(input,transport,clock);
   if(status.officialCancelled)return {done:await complete(status.statusEvidenceSha256)};
   // AMEGO accepted, but the upload to the MOF platform failed: upload problem.
   if(status.uploadStatus===91)return {done:await finish({...result,executionState:"problem",errorCode:"AMEGO_UPLOAD_FAILED"})};
   if(status.type==="NOT_FOUND")return {done:await giveBack("光貿查無此折讓單，無法作廢；申請已退回結案。","AMEGO_ALLOWANCE_NOT_FOUND")};
   if(!status.definitiveOpen){
    if([1,2,3,31,32].includes(status.uploadStatus))return {done:await finish({...result,executionState:"processing"})};
    return {done:await finish({...result,executionState:"problem",errorCode:"AMEGO_STATUS_"+status.type})};
   }
   return {open:true as const};
  }
  const before=await follow();
  if(before.done)return before.done;
  await claim();
  const last=await db.prepare(`SELECT MAX(attempt) AS last,MAX(started_at) AS started FROM allowance_void_send_attempts WHERE application_id=?1`)
   .bind(t.applicationId).first<{last:number|null;started:string|null}>();
  if(!last)throw new Error("VOID_ATTEMPTS_UNAVAILABLE");
  // Give AMEGO a moment between same-number posts; the answer is idempotent.
  if(last.started&&clock().valueOf()-Date.parse(last.started)<60_000)
   return await finish({...result,executionState:"processing"});
  const attempt=(last.last??0)+1,at=clock().toISOString();
  const saved=await db.prepare(`INSERT INTO allowance_void_send_attempts(application_id,attempt,started_at)
   SELECT ?1,?2,?3 WHERE COALESCE((SELECT MAX(attempt) FROM allowance_void_send_attempts WHERE application_id=?1),0)=?2-1`)
   .bind(t.applicationId,attempt,at).run();
  if((!Number.isSafeInteger(saved.meta.changes)||saved.meta.changes<=0))throw new Error("VOID_ATTEMPT_CHANGED_NO_POST");
  await recordExecutionEvent(db,t,"void","send_started",requestId,clock,{attempt,responseReceived:false});
  const sent=await postAllowanceVoidOnce(input,transport,clock, httpStatus=>recordExecutionEvent(db,t,"void","http_response",requestId,clock,{attempt,httpStatus,responseReceived:true}));
  const code="code" in sent?sent.code:undefined;
  if(code!==undefined)await db.prepare(`UPDATE allowance_void_send_attempts SET response_received=1,provider_code=?3
   WHERE application_id=?1 AND attempt=?2 AND response_received=0`).bind(t.applicationId,attempt,code).run();
  await recordExecutionEvent(db,t,"void","send_response",requestId,clock,{attempt,code,responseReceived:code!==undefined});
  await db.prepare(`INSERT INTO allowance_void_audit(application_id,workspace_id,kind,actor_id,device_id,recorded_at)
   VALUES(?1,?2,?3,?4,?5,?6)`).bind(t.applicationId,t.workspaceId,
   code===0?"accepted_unconfirmed":code===undefined?"unknown_result":"rejected_unconfirmed",
   actor.employeeId,t.deviceId,clock().toISOString()).run();
  const disposition=code===undefined?"unknown":g0501Disposition(code);
  if(disposition==="returned")return await giveBack(amegoCodeText(code!)+"；光貿未作廢此折讓，申請已退回結案。","AMEGO_"+code);
  if(disposition==="configuration")return await finish({...result,executionState:"problem",errorCode:"AMEGO_"+code});
  if(disposition==="retry"||disposition==="wait")return await finish({...result,executionState:"processing",errorCode:"AMEGO_"+code});
  // accepted, already voided or unknown: AMEGO's status decides.
  const after=await follow();
  if(after.done)return after.done;
  return await finish({...result,executionState:"processing"});
 }catch(error){
  const errorCode=executionError(error);
  await recordExecutionEvent(db,t,"void","execution_failed",requestId,clock,{errorCode});
  return await finish({applicationId:t.applicationId,executionState:"problem",errorCode});
 }
}
