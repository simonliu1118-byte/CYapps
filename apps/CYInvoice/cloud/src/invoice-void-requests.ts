// Cross-machine invoice void (發票作廢): request owner. Mirrors the allowance
// void application: the business payload is authenticated ciphertext, the
// invoice is identified for exclusion only by a keyed HMAC fingerprint, and the
// approval (open -> approved) is the single decision. Execution (AMEGO f0501)
// lives in invoice-void-one-shot-coordinator.ts.
import {encryptCompanyBusinessData,decryptCompanyBusinessData} from "./company-settings";
import {allowanceActorParticipant,allowanceKeyedHash,allowanceParticipantText,readAllowanceParticipant,activeDevice,
 type AllowanceActor,type AllowanceActorSource,type AllowanceParticipant,type CloudAllowanceContext} from "./allowance-frozen-store";

export const PAPER_STATES=["electronic","not_printed_or_not_delivered","collected","uncollected"] as const;
export type PaperReceiptState=typeof PAPER_STATES[number];
export const PAPER_STATE_TEXT:Record<PaperReceiptState,string>={
 electronic:"電子發票（無紙本）",not_printed_or_not_delivered:"未列印或未交付",collected:"已收回",uncollected:"尚未收回"};
export const INVOICE_VOID_REASON_MAX=10;
export const INVOICE_BLOCKED_BY_ALLOWANCE_TEXT="這張發票有折讓或折讓作廢尚未結案，不能作廢";
export const ALLOWANCE_BLOCKED_BY_INVOICE_VOID_TEXT="這張發票有作廢申請尚未結案，不能折讓";

export interface NewInvoiceVoid {
 workspaceId:string;applicationId:string;deviceId:string;
 environment:"test"|"production";invoiceNumber:string;reason:string;
 paperReceiptState:PaperReceiptState;
}
export interface InvoiceVoidStatus {applicationId:string;status:"open"|"approved";revision:1|2;created:boolean;}
const ID=/^[A-Za-z0-9_-]{8,100}$/;
const INVOICE=/^[A-Z]{2}[0-9]{8}$/;
const isManager=(a:AllowanceActor)=>a.workspaceRole==="ADMIN"||a.workspaceRole==="SUPER_ADMIN";
const valid=(a:AllowanceActor|null,ws:string):a is AllowanceActor=>!!a&&a.workspaceId===ws&&
 typeof a.employeeId==="string"&&a.employeeId.length>=1&&a.employeeId.length<=100&&
 ["USER","ADMIN","SUPER_ADMIN"].includes(a.workspaceRole);
const sameActor=(a:AllowanceActor|null,b:AllowanceActor|null,ws:string)=>valid(a,ws)&&valid(b,ws)&&
 a.employeeId===b.employeeId&&a.workspaceRole===b.workspaceRole;
export function validInvoiceVoidReason(reason:unknown):reason is string{
 return typeof reason==="string"&&reason.trim()===reason&&[...reason].length>=1&&
  [...reason].length<=INVOICE_VOID_REASON_MAX&&!/[\u0000-\u001f\u007f]/u.test(reason);
}
const fieldName=(id:string,hash:string)=>"invoice-void/"+id+"/"+hash;
const returnField=(id:string)=>"invoice-void-return/"+id;
async function companySeller(db:D1Database,ws:string):Promise<string>{
 const row=await db.prepare("SELECT seller_invoice,amego_app_key_ciphertext FROM company_settings WHERE workspace_id=?1")
  .bind(ws).first<{seller_invoice:string;amego_app_key_ciphertext:string|null}>();
 if(!row||!/^\d{8}$/.test(row.seller_invoice)||!row.amego_app_key_ciphertext)throw new Error("INVOICE_VOID_COMPANY_NOT_CONFIGURED");
 return row.seller_invoice;
}
export const invoiceFingerprint=(keyHex:string,ws:string,seller:string,environment:string,invoice:string)=>
 allowanceKeyedHash(keyHex,"invoice-serialize",[ws,seller,environment,invoice]);
const requestHashOf=(keyHex:string,ws:string,seller:string,i:NewInvoiceVoid)=>
 allowanceKeyedHash(keyHex,"invoice-void-request",[ws,seller,i.environment,i.applicationId,i.invoiceNumber,i.reason,i.paperReceiptState]);

// Unclosed allowance / allowance void on this invoice (the guard trigger is the authority).
export async function invoiceBlockedByAllowance(db:D1Database,ws:string,environment:string,seller:string,fingerprint:string):Promise<boolean>{
 const row=await db.prepare(`SELECT 1 AS blocked WHERE EXISTS(SELECT 1 FROM allowance_frozen_requests f JOIN allowance_applications a ON a.application_id=f.application_id
   WHERE f.seller_invoice=?3 AND f.environment=?2 AND f.original_invoice_fingerprint=?4 AND a.workspace_id=?1
   AND a.returned_at IS NULL AND (a.status IN ('open','review') OR (a.status='approved' AND a.execution_state<>'completed')))
  OR EXISTS(SELECT 1 FROM allowance_void_requests v WHERE v.workspace_id=?1 AND v.environment=?2 AND v.original_invoice_fingerprint=?4
   AND v.returned_at IS NULL AND (v.status='open' OR v.execution_state<>'completed'))`)
  .bind(ws,environment,seller,fingerprint).first();
 return !!row;
}

export async function createCloudInvoiceVoid(db:D1Database,i:NewInvoiceVoid,ctx:CloudAllowanceContext,
 authority:AllowanceActorSource,verifyInvoice:()=>Promise<void>):Promise<InvoiceVoidStatus>{
 if(!ID.test(i.applicationId)||!INVOICE.test(i.invoiceNumber)||!(PAPER_STATES as readonly string[]).includes(i.paperReceiptState)||
  !validInvoiceVoidReason(i.reason)||(i.environment!=="test"&&i.environment!=="production")||i.environment!==ctx.environment)
  throw new Error("INVOICE_VOID_REQUEST_INVALID");
 const first=await authority.revalidate();
 if(!valid(first,i.workspaceId))throw new Error("INVOICE_VOID_AUTH_REQUIRED");
 // The AMEGO cancel reason carries the 4-digit employee number (desktop contract).
 if(!allowanceActorParticipant(first))throw new Error("INVOICE_VOID_EMPLOYEE_NUMBER_REQUIRED");
 if(!await activeDevice(db,i.workspaceId,i.deviceId))throw new Error("INVOICE_VOID_DEVICE_INACTIVE");
 const seller=await companySeller(db,i.workspaceId);
 const requestHash=await requestHashOf(ctx.encryptionKeyHex,i.workspaceId,seller,i);
 const fingerprint=await invoiceFingerprint(ctx.encryptionKeyHex,i.workspaceId,seller,i.environment,i.invoiceNumber);
 const existing=await db.prepare("SELECT request_hash,status,revision FROM invoice_void_requests WHERE application_id=?1 AND workspace_id=?2")
  .bind(i.applicationId,i.workspaceId).first<{request_hash:string;status:"open"|"approved";revision:1|2}>();
 if(existing){
  if(existing.request_hash!==requestHash)throw new Error("INVOICE_VOID_APPLICATION_ID_CONFLICT");
  return {applicationId:i.applicationId,status:existing.status,revision:existing.revision,created:false};
 }
 if(await invoiceBlockedByAllowance(db,i.workspaceId,i.environment,seller,fingerprint))throw new Error("INVOICE_VOID_BLOCKED_BY_ALLOWANCE");
 const active=await db.prepare(`SELECT application_id FROM invoice_void_requests WHERE workspace_id=?1 AND environment=?2
  AND invoice_fingerprint=?3 AND returned_at IS NULL AND execution_state<>'completed' LIMIT 1`)
  .bind(i.workspaceId,i.environment,fingerprint).first();
 if(active)throw new Error("INVOICE_VOID_ALREADY_ACTIVE");
 await verifyInvoice();
 const requesterNow=await authority.revalidate();
 if(!sameActor(first,requesterNow,i.workspaceId))throw new Error("INVOICE_VOID_AUTH_CHANGED");
 const ciphertext=await encryptCompanyBusinessData(ctx.encryptionKeyHex,i.workspaceId,fieldName(i.applicationId,requestHash),
  JSON.stringify({v:1,invoiceNumber:i.invoiceNumber,reason:i.reason,paperReceiptState:i.paperReceiptState,requester:allowanceActorParticipant(first)}));
 // The requester's own authenticated request is the decision unless the paper
 // proof is still uncollected (then a manager decides).
 const decided=i.paperReceiptState!=="uncollected";
 const at=new Date().toISOString();
 try{
  const result=await db.prepare(`INSERT INTO invoice_void_requests
   (application_id,workspace_id,opened_by_device_id,environment,seller_invoice,invoice_fingerprint,request_hash,frozen_ciphertext,
    requester_actor_id,status,revision,approval_kind,manager_actor_id,manager_device_id,authority_snapshot,approved_at,created_at,updated_at)
   SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?17
   FROM devices d JOIN workspaces w ON w.workspace_id=d.workspace_id JOIN company_settings c ON c.workspace_id=w.workspace_id
   WHERE w.workspace_id=?2 AND w.status='active' AND d.device_id=?3 AND d.status='active' AND d.employee_authority_state='cloud'
   AND c.seller_invoice=?5 AND c.amego_app_key_ciphertext IS NOT NULL`)
   .bind(i.applicationId,i.workspaceId,i.deviceId,i.environment,seller,fingerprint,requestHash,ciphertext,first.employeeId,
    decided?"approved":"open",decided?2:1,decided?"requester":null,decided?first.employeeId:null,decided?i.deviceId:null,
    decided?first.authoritySnapshot??null:null,decided?at:null,at).run();
  if(!Number.isSafeInteger(result.meta.changes)||result.meta.changes<=0)throw new Error("INVOICE_VOID_CREATE_STALE");
 }catch(error){
  const text=error instanceof Error?error.message:"";
  if(/INVOICE_VOID_BLOCKED_BY_ALLOWANCE/.test(text))throw new Error("INVOICE_VOID_BLOCKED_BY_ALLOWANCE");
  if(/UNIQUE constraint failed|idx_invoice_void_one_active/.test(text))throw new Error("INVOICE_VOID_ALREADY_ACTIVE");
  if(/^INVOICE_VOID_CREATE_STALE$/.test(text))throw error;
  // Lost reply: the original ID is read back, never re-created.
  const saved=await db.prepare("SELECT request_hash,status,revision FROM invoice_void_requests WHERE application_id=?1 AND workspace_id=?2")
   .bind(i.applicationId,i.workspaceId).first<{request_hash:string;status:"open"|"approved";revision:1|2}>().catch(()=>null);
  if(saved?.request_hash===requestHash)return {applicationId:i.applicationId,status:saved.status,revision:saved.revision,created:false};
  throw new Error("INVOICE_VOID_CREATE_UNCONFIRMED");
 }
 return {applicationId:i.applicationId,status:decided?"approved":"open",revision:decided?2:1,created:true};
}

export interface StoredInvoiceVoid {
 applicationId:string;workspaceId:string;environment:"test"|"production";sellerInvoice:string;
 status:"open"|"approved";revision:number;approvalKind:"requester"|"manager"|null;
 requesterActorId:string;requester?:AllowanceParticipant;managerActorId:string|null;
 managerParticipant?:AllowanceParticipant;approvedAt:string|null;
 invoiceNumber:string;reason:string;paperReceiptState:PaperReceiptState;
 executionState:"processing"|"completed"|"problem";lastError:string;nextCheckAt:string;
 returnedAt:string|null;returnCiphertext:string|null;createdAt:string;requestId:string;
}
interface Row {
 application_id:string;workspace_id:string;environment:"test"|"production";seller_invoice:string;invoice_fingerprint:string;
 request_hash:string;frozen_ciphertext:string;requester_actor_id:string;status:"open"|"approved";revision:number;
 approval_kind:"requester"|"manager"|null;manager_actor_id:string|null;authority_snapshot:string|null;approved_at:string|null;
 execution_state:"processing"|"completed"|"problem";last_error:string;next_check_at:string;request_id:string;
 returned_at:string|null;return_ciphertext:string|null;created_at:string;
}
function managerFromSnapshot(row:Row):AllowanceParticipant|undefined{
 if(row.approval_kind==="requester")return undefined;
 try{
  const saved=JSON.parse(row.authority_snapshot??"null") as Record<string,unknown>|null;
  if(saved&&saved.employeeId===row.manager_actor_id)
   return readAllowanceParticipant({actorId:row.manager_actor_id,employeeNo:saved.employeeNo,name:saved.displayName},row.manager_actor_id!);
 }catch{/* label only */}
 return undefined;
}
// Decrypts and re-verifies the frozen request. Trusted callers only.
export async function loadInvoiceVoid(db:D1Database,workspaceId:string,applicationId:string,ctx:CloudAllowanceContext):Promise<StoredInvoiceVoid>{
 const row=await db.prepare("SELECT * FROM invoice_void_requests WHERE application_id=?1 AND workspace_id=?2 LIMIT 1")
  .bind(applicationId,workspaceId).first<Row>();
 if(!row||row.environment!==ctx.environment)throw new Error("NOT_FOUND");
 let frozen:{v?:unknown;invoiceNumber?:unknown;reason?:unknown;paperReceiptState?:unknown;requester?:unknown};
 try{frozen=JSON.parse(await decryptCompanyBusinessData(ctx.encryptionKeyHex,workspaceId,fieldName(applicationId,row.request_hash),row.frozen_ciphertext));}
 catch{throw new Error("INVOICE_VOID_FROZEN_UNAVAILABLE");}
 if(!frozen||frozen.v!==1||typeof frozen.invoiceNumber!=="string"||!INVOICE.test(frozen.invoiceNumber)||!validInvoiceVoidReason(frozen.reason)||
  typeof frozen.paperReceiptState!=="string"||!(PAPER_STATES as readonly string[]).includes(frozen.paperReceiptState))
  throw new Error("INVOICE_VOID_FROZEN_INVALID");
 const input:NewInvoiceVoid={workspaceId,applicationId,deviceId:"",environment:row.environment,invoiceNumber:frozen.invoiceNumber,
  reason:frozen.reason,paperReceiptState:frozen.paperReceiptState as PaperReceiptState};
 if(await requestHashOf(ctx.encryptionKeyHex,workspaceId,row.seller_invoice,input)!==row.request_hash||
  await invoiceFingerprint(ctx.encryptionKeyHex,workspaceId,row.seller_invoice,row.environment,frozen.invoiceNumber)!==row.invoice_fingerprint)
  throw new Error("INVOICE_VOID_FROZEN_MISMATCH");
 return {applicationId,workspaceId,environment:row.environment,sellerInvoice:row.seller_invoice,status:row.status,revision:row.revision,
  approvalKind:row.approval_kind,requesterActorId:row.requester_actor_id,
  requester:readAllowanceParticipant(frozen.requester,row.requester_actor_id),managerActorId:row.manager_actor_id,
  managerParticipant:managerFromSnapshot(row),approvedAt:row.approved_at,invoiceNumber:frozen.invoiceNumber,reason:frozen.reason,
  paperReceiptState:input.paperReceiptState,executionState:row.execution_state,lastError:row.last_error,nextCheckAt:row.next_check_at,
  returnedAt:row.returned_at,returnCiphertext:row.return_ciphertext,createdAt:row.created_at,requestId:row.request_id};
}
// 4-digit employee numbers as the desktop builds them: "requester-reason" or "manager-requester-reason".
export function invoiceVoidCancelReason(v:StoredInvoiceVoid):string{
 const requester=v.requester?.employeeNo;
 if(!requester)throw new Error("INVOICE_VOID_EMPLOYEE_NUMBER_REQUIRED");
 const manager=v.approvalKind==="manager"?v.managerParticipant?.employeeNo:undefined;
 if(v.approvalKind==="manager"&&!manager)throw new Error("INVOICE_VOID_EMPLOYEE_NUMBER_REQUIRED");
 return (manager?[manager,requester,v.reason]:[requester,v.reason]).join("-");
}

export async function approveCloudInvoiceVoid(db:D1Database,t:{workspaceId:string;applicationId:string;deviceId:string},
 authority:AllowanceActorSource):Promise<{applicationId:string;status:"approved";revision:2}>{
 const first=await authority.revalidate();
 if(!valid(first,t.workspaceId)||!isManager(first))throw new Error("MANAGER_REQUIRED");
 if(!allowanceActorParticipant(first))throw new Error("INVOICE_VOID_EMPLOYEE_NUMBER_REQUIRED");
 const at=new Date().toISOString();
 const result=await db.prepare(`UPDATE invoice_void_requests SET status='approved',revision=2,approval_kind='manager',
   manager_actor_id=?3,manager_device_id=?4,authority_snapshot=?5,approved_at=?6,updated_at=?6
   WHERE application_id=?1 AND workspace_id=?2 AND status='open' AND returned_at IS NULL AND execution_state<>'completed'
   AND EXISTS(SELECT 1 FROM devices d JOIN workspaces w ON w.workspace_id=d.workspace_id WHERE d.device_id=?4 AND d.workspace_id=?2
    AND d.status='active' AND d.employee_authority_state='cloud' AND w.status='active')`)
  .bind(t.applicationId,t.workspaceId,first.employeeId,t.deviceId,first.authoritySnapshot??null,at).run();
 if(!Number.isSafeInteger(result.meta.changes)||result.meta.changes<=0)throw new Error("INVOICE_VOID_NOT_PENDING");
 const last=await authority.revalidate();
 if(!sameActor(first,last,t.workspaceId))throw new Error("INVOICE_VOID_AUTH_CHANGED");
 return {applicationId:t.applicationId,status:"approved",revision:2};
}

// 退回結案 by a manager, or withdrawal of an own open request.
export async function returnCloudInvoiceVoid(db:D1Database,t:{workspaceId:string;applicationId:string;deviceId:string},
 ctx:CloudAllowanceContext,authority:AllowanceActorSource,reason:string):Promise<void>{
 const actor=await authority.revalidate();
 if(!valid(actor,t.workspaceId))throw new Error("INVOICE_VOID_AUTH_REQUIRED");
 const at=new Date().toISOString();
 const participant=actor.employeeNo&&actor.displayName?actor.employeeNo+" "+actor.displayName:"姓名未取得";
 const ciphertext=await encryptCompanyBusinessData(ctx.encryptionKeyHex,t.workspaceId,returnField(t.applicationId),
  JSON.stringify({reason,actorId:actor.employeeId,participant}));
 const result=await db.prepare(`UPDATE invoice_void_requests SET returned_at=?3,return_ciphertext=?4,execution_state='completed',
   updated_at=?3,last_error=''
   WHERE application_id=?1 AND workspace_id=?2 AND status='open' AND returned_at IS NULL AND execution_state<>'completed'
   AND (?5=1 OR requester_actor_id=?6)
   AND EXISTS(SELECT 1 FROM devices d JOIN workspaces w ON w.workspace_id=d.workspace_id WHERE d.device_id=?7 AND d.workspace_id=?2
    AND d.status='active' AND d.employee_authority_state='cloud' AND w.status='active')`)
  .bind(t.applicationId,t.workspaceId,at,ciphertext,isManager(actor)?1:0,actor.employeeId,t.deviceId).run();
 if(!Number.isSafeInteger(result.meta.changes)||result.meta.changes<=0)throw new Error("RETURN_NOT_PENDING");
 const last=await authority.revalidate();
 if(!sameActor(actor,last,t.workspaceId))throw new Error("INVOICE_VOID_AUTH_CHANGED");
}
export {allowanceParticipantText};
