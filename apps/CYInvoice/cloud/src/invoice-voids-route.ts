// Cross-machine invoice void (發票作廢) HTTP owner. Same authentication pattern
// as allowances-route.ts: CYID employee credentials in the body, Device auth,
// request id. Any machine can create; a manager on any machine decides/handles.
import {cyIdBinding,cyIdDevice,usesCyId,CyIdError,type CyIdEnv} from "./cyid";
import {auth,checkDevice,manager} from "./allowances-route";
import {loadAmegoCompanySettingsForGateway,amegoCredentialsForEnvironment} from "./company-settings";
import {readOfficialInvoiceVoidView} from "./amego-invoice-void";
import {OfficialInvoiceQueryError} from "./amego-invoice-query";
import {createCloudInvoiceVoid,approveCloudInvoiceVoid,returnCloudInvoiceVoid,PAPER_STATES,
 INVOICE_BLOCKED_BY_ALLOWANCE_TEXT,type PaperReceiptState} from "./invoice-void-requests";
import {executeCloudInvoiceVoid,recordInvoiceVoidEvent} from "./invoice-void-one-shot-coordinator";
import {invoiceVoidView} from "./invoice-void-view";
import type {CloudAllowanceContext} from "./allowance-frozen-store";

interface Env extends CyIdEnv {DB:D1Database;SCHEMA_VERSION:string;ALLOWANCE_API_ENABLED?:string;COMPANY_SETTINGS_KEY_HEX?:string;}
const keys:Record<string,readonly string[]>={
 create:["employeeNo","password","applicationId","environment","invoiceNumber","reason","paperReceiptState"],
 approve:["employeeNo","password","applicationId"],
 withdraw:["employeeNo","password","applicationId","reason"],
 status:["employeeNo","password","applicationId"],
 detail:["employeeNo","password","applicationId"],
 view:["applicationId"],
 "return-acknowledge":["employeeNo","password","applicationId"]};
const MESSAGES:Record<string,string>={
 INVOICE_VOID_BLOCKED_BY_ALLOWANCE:INVOICE_BLOCKED_BY_ALLOWANCE_TEXT,
 INVOICE_HAS_ACTIVE_ALLOWANCE:"此發票已有折讓，須先作廢折讓",
 INVOICE_VOID_ALREADY_ACTIVE:"這張發票已有作廢申請尚未結案",
 INVOICE_NOT_FOUND_AT_AMEGO:"光貿查無此發票",
 INVOICE_ALREADY_VOIDED:"光貿已將這張發票作廢",
 INVOICE_VOID_PENDING_AT_AMEGO:"光貿已有這張發票的作廢處理中",
 INVOICE_NOT_READY_FOR_VOID:"這張發票在光貿的狀態尚不能作廢",
 INVOICE_VOID_NOT_PENDING:"這筆作廢申請已不是待核准狀態",
 RETURN_NOT_PENDING:"這筆作廢申請已不是待處理狀態，不能退回",
 INVOICE_VOID_APPLICATION_ID_CONFLICT:"申請編號已被不同內容使用",
 INVOICE_VOID_EMPLOYEE_NUMBER_REQUIRED:"取不到員工編號，無法送出作廢"};
const reply=(status:number,data:Record<string,unknown>)=>Response.json({ok:status<300,...data},
 {status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
const idOk=(v:unknown)=>typeof v==="string"&&/^[A-Za-z0-9_-]{8,100}$/.test(v);
async function read(req:Request,action:string):Promise<Record<string,unknown>|null>{
 const header=req.headers.get("content-length");
 if(header!==null&&(!/^\d+$/.test(header)||Number(header)>4096))return null;
 if(!req.body)return null;
 let text:string;
 try{text=await req.text();}catch{return null;}
 if(text.length>4096)return null;
 let body:unknown;
 try{body=JSON.parse(text);}catch{return null;}
 if(!body||typeof body!=="object"||Array.isArray(body))return null;
 const v=body as Record<string,unknown>;
 return Object.keys(v).every(k=>keys[action].includes(k))?v:null;
}
export async function handleInvoiceVoids(req:Request,env:Env,context?:ExecutionContext):Promise<Response|null>{
 const path=new URL(req.url).pathname;
 if(!path.startsWith("/v1/invoice-voids/"))return null;
 const action=path.split("/").at(-1)!;
 if(!Object.hasOwn(keys,action))return reply(404,{error:{code:"NOT_FOUND"}});
 if(req.method!=="POST")return reply(405,{error:{code:"METHOD_NOT_ALLOWED"}});
 if(!usesCyId(env)||(action!=="view"&&!env.cyIdContext))return reply(403,{error:{code:"CYID_REQUIRED"}});
 if(Number(env.SCHEMA_VERSION)<24)return reply(503,{error:{code:"INVOICE_VOID_UPDATE_REQUIRED"}});
 if(env.ALLOWANCE_API_ENABLED!=="true"||!env.COMPANY_SETTINGS_KEY_HEX)return reply(503,{error:{code:"INVOICE_VOIDS_NOT_READY"}});
 const input=await read(req,action);
 if(!input||!idOk(input.applicationId))return reply(400,{error:{code:"INVALID_REQUEST"}});
 const supplied=req.headers.get("x-request-id")??"";
 const requestId=/^[A-Za-z0-9_.:-]{1,128}$/.test(supplied)?supplied:"req-"+crypto.randomUUID();
 try{
  const binding=cyIdBinding(env),dev=await cyIdDevice(req,env),authority=auth(env);
  const actor=action==="view"?null:await authority.revalidate();
  if((action!=="view"&&!actor)||dev.workspace_id!==binding.workspaceId||!await checkDevice(env.DB,dev.device_id,binding.workspaceId))
   return reply(403,{error:{code:"AUTHORITY_CHANGED"}});
  const target={workspaceId:binding.workspaceId,applicationId:input.applicationId as string,deviceId:dev.device_id};
  const key=env.COMPANY_SETTINGS_KEY_HEX;
  let environment:"test"|"production";
  if(action==="create"){
   if(input.environment!=="test"&&input.environment!=="production")return reply(400,{error:{code:"INVALID_ENVIRONMENT"}});
   environment=input.environment;
  }else{
   const source=await env.DB.prepare("SELECT environment FROM invoice_void_requests WHERE workspace_id=?1 AND application_id=?2")
    .bind(target.workspaceId,target.applicationId).first<{environment:"test"|"production"}>();
   if(!source)return reply(404,{error:{code:"NOT_FOUND"}});
   environment=source.environment;
  }
  const ctx:CloudAllowanceContext={encryptionKeyHex:key,environment};
  // The approval is the decision: execution carries it out and runtime sync resumes it.
  const run=async()=>{
   const work=executeCloudInvoiceVoid(env.DB,target,ctx,fetch,()=>new Date(),requestId);
   if(context){context.waitUntil(work);return {executionState:"processing" as const};}
   const result=await work;
   return {executionState:result.executionState,returned:result.returned,errorCode:result.errorCode};
  };
  if(action==="view"||action==="detail"){
   const view=await invoiceVoidView(env.DB,target,ctx,action==="view"?{deviceRead:true}:{actor:actor!});
   if(!await checkDevice(env.DB,dev.device_id,binding.workspaceId))return reply(403,{error:{code:"DEVICE_INVALID"}});
   return reply(200,view);
  }
  if(action==="status"){
   const row=await env.DB.prepare(`SELECT status,revision,execution_state,last_error,returned_at,requester_actor_id FROM invoice_void_requests
    WHERE application_id=?1 AND workspace_id=?2`).bind(target.applicationId,target.workspaceId)
    .first<{status:string;revision:number;execution_state:string;last_error:string;returned_at:string|null;requester_actor_id:string}>();
   if(!row||(!manager(actor!)&&row.requester_actor_id!==actor!.employeeId))return reply(404,{error:{code:"NOT_FOUND"}});
   return reply(200,{applicationId:target.applicationId,status:row.returned_at?"withdrawn":row.status,revision:row.revision,
    executionState:row.execution_state,lastError:row.last_error,completed:!row.returned_at&&row.execution_state==="completed"});
  }
  if(action==="create"){
   if(typeof input.invoiceNumber!=="string"||typeof input.reason!=="string"||
     typeof input.paperReceiptState!=="string"||!(PAPER_STATES as readonly string[]).includes(input.paperReceiptState))
    return reply(400,{error:{code:"INVALID_REQUEST"}});
   const verify=async()=>{
    const company=await loadAmegoCompanySettingsForGateway(env.DB,target.workspaceId,key);
    const credentials=amegoCredentialsForEnvironment(company,environment);
    const view=await readOfficialInvoiceVoidView({...credentials,originalInvoiceNumber:input.invoiceNumber as string});
    if(view.state==="not_found")throw new Error("INVOICE_NOT_FOUND_AT_AMEGO");
    if(view.state==="voided")throw new Error("INVOICE_ALREADY_VOIDED");
    if(view.state==="pending")throw new Error("INVOICE_VOID_PENDING_AT_AMEGO");
    if(view.state!=="issued")throw new Error("INVOICE_NOT_READY_FOR_VOID");
    // An issued, not voided allowance must be voided first (AMEGO 3050141).
    if(view.activeAllowance)throw new Error("INVOICE_HAS_ACTIVE_ALLOWANCE");
   };
   const created=await createCloudInvoiceVoid(env.DB,{...target,environment,invoiceNumber:input.invoiceNumber,reason:input.reason,
    paperReceiptState:input.paperReceiptState as PaperReceiptState},ctx,authority,verify);
   try{await recordInvoiceVoidEvent(env.DB,target,created.created?"created":"create_replayed",requestId,()=>new Date());}catch{/* diagnostic only */}
   if(created.status==="approved"){
    const done=await run();
    return reply(200,{applicationId:created.applicationId,status:"approved",revision:2,...done});
   }
   return reply(200,{applicationId:created.applicationId,status:"open",revision:1,executionState:"processing"});
  }
  if(action==="withdraw"){
   if(typeof input.reason!=="string"||!input.reason.trim()||input.reason.length>20||/[\x00-\x1f\x7f]/.test(input.reason))
    return reply(400,{error:{code:"RETURN_REASON_REQUIRED"}});
   await returnCloudInvoiceVoid(env.DB,target,ctx,authority,input.reason.trim());
   try{await recordInvoiceVoidEvent(env.DB,target,"returned",requestId,()=>new Date());}catch{/* diagnostic only */}
   return reply(200,{applicationId:target.applicationId,status:"withdrawn"});
  }
  if(!manager(actor!))return reply(403,{error:{code:"MANAGER_REQUIRED"}});
  if(action==="approve"){
   await approveCloudInvoiceVoid(env.DB,target,authority);
   const done=await run();
   return reply(200,{applicationId:target.applicationId,status:"approved",revision:2,...done});
  }
  // return-acknowledge: a system return stays a company problem until an administrator confirms it.
  const exists=()=>env.DB.prepare("SELECT 1 AS ok FROM allowance_return_acknowledgements WHERE operation='invoice_void' AND application_id=?1 AND workspace_id=?2")
   .bind(target.applicationId,target.workspaceId).first();
  const done=()=>reply(200,{applicationId:target.applicationId,operation:"invoice_void",acknowledged:true});
  if(await exists())return done();
  const pending=await env.DB.prepare("SELECT application_id FROM invoice_void_requests WHERE application_id=?1 AND workspace_id=?2 AND status='approved' AND returned_at IS NOT NULL")
   .bind(target.applicationId,target.workspaceId).first();
  if(!pending)return reply(409,{error:{code:"RETURN_ACK_NOT_PENDING"}});
  await env.DB.prepare(`INSERT INTO allowance_return_acknowledgements(operation,application_id,workspace_id,actor_id,device_id,acknowledged_at)
   VALUES('invoice_void',?1,?2,?3,?4,?5)`).bind(target.applicationId,target.workspaceId,actor!.employeeId,dev.device_id,new Date().toISOString()).run()
   .catch(async e=>{if(!await exists())throw e;});
  return done();
 }catch(error){
  const officialQuery=error instanceof OfficialInvoiceQueryError?error.diagnostic:undefined;
  const code=error instanceof CyIdError?error.code:
   error instanceof Error&&/^[A-Z0-9_]{3,100}$/.test(error.message)?error.message:"INVOICE_VOID_RESULT_OR_STORAGE_UNKNOWN";
  const status=error instanceof CyIdError?error.status:code==="NOT_FOUND"?404:code==="MANAGER_REQUIRED"?403:409;
  return reply(status,{error:{code,message:MESSAGES[code],requestId,officialQuery}});
 }
}
