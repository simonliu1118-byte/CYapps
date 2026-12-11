import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";
import {createHash} from "node:crypto";
// C3c2 ONLY synthetic source execution. No Cloudflare D1, Worker route,
// official AMEGO network or g0401/g0501 financial mutations.
async function bundle(path){
 const b=await build({entryPoints:["src/"+path],bundle:true,write:false,
  format:"esm",platform:"node",target:"node24"});
 return import("data:text/javascript;base64,"+
  Buffer.from(b.outputFiles[0].text).toString("base64"));
}
const {handleAllowances:handle}=await bundle("allowances-route.ts");
const {handleRuntimeSync}=await bundle("runtime-sync.ts");
const {approveCloudAllowanceAfterOfficialProof:approve}=
 await bundle("allowance-manager-approval.ts");
const {reserveApprovedCloudAllowanceNumber:reserve}=
 await bundle("allowance-number-reservation.ts");
const {createEncryptedCloudAllowance:create}=await bundle("allowance-frozen-store.ts");
const {encryptCompanyBusinessData:seal}=await bundle("company-settings.ts");
const {returnApprovedRequest}=await bundle("allowance-one-shot-coordinator.ts");

const ws="ws_c3c2",devA="dev_11111111-1111-4111-8111-111111111111",
 devB="dev_22222222-2222-4222-8222-222222222222";
const context={encryptionKeyHex:"aa".repeat(32),environment:"test"};
const employee={workspaceId:ws,employeeId:"employee",workspaceRole:"USER"};
const manager={workspaceId:ws,employeeId:"manager",workspaceRole:"ADMIN"};
const authority=(a=manager)=>({revalidate:async()=>a});
const time=new Date("2026-10-19T08:00:00.000Z"),clock=()=>time;
const invoice="AB12345678";
const template=JSON.stringify({AllowanceNumber:"",AllowanceType:2,
 AllowanceDate:"20261019",TotalAmount:50,TaxAmount:0,
 BuyerName:"FAKE BUYER",BuyerIdentifier:"0000000000",
 ProductItem:[{OriginalInvoiceNumber:invoice,OriginalInvoiceDate:20261019,
  OriginalDescription:"FAKE ITEM",Quantity:1,UnitPrice:50,
  Amount:50,Tax:0,TaxType:1}]});
const app1="application_c3c2_one",app2="application_c3c2_two";
const input=id=>({workspaceId:ws,applicationId:id,deviceId:devA,
 environment:"test",originalInvoiceNumber:invoice,allowanceDay:"20261019",
 requestedGross:50,reason:"Reason private",unnumberedTemplateJson:template});
const approvalTarget=id=>({workspaceId:ws,applicationId:id,
 deviceId:devB,expectedRevision:2});
const reserveTarget=id=>({...approvalTarget(id),expectedRevision:3});
const sendTarget=(id,number)=>({...reserveTarget(id),
 ledgerId:number.ledgerId,allowanceNumber:number.allowanceNumber});
const invoiceRecord={order_id:"SYNTHETIC_ORDER",invoice_number:invoice,status:99,cancel_date:0,
 total_amount:100,invoice_date:20261019,detail_vat:1,tax_amount:5,
 product_item:[{description:"FAKE ORIGINAL"}],allowance:[],wait:[]};
function fakeOfficial(row=invoiceRecord,onCall=()=>{}){
 let calls=0;
 return {get count(){return calls;},transport:async (url,opts)=>{
  calls++;onCall(url);
  assert.equal(url,"https://invoice-api.amego.tw/json/invoice_query");
  assert.equal(opts.method,"POST");
  assert.equal(opts.redirect,"manual");
  const form=new URLSearchParams(opts.body);
  assert.equal(form.get("invoice"),"12345678");
  assert.deepEqual(JSON.parse(form.get("data")),
   {type:"invoice",invoice_number:invoice});
  assert.equal(form.get("sign"),
   createHash("md5").update(form.get("data")+form.get("time")+
     "sHeq7t8G1wiQvhAuIM27").digest("hex"));
  return Response.json({code:0,data:[row]});
 }};
}
// Entirely synthetic transport: no Cloudflare, no AMEGO network access.
function fakeOneShotProvider(allowanceNumber,collision=false,expectedKey="sHeq7t8G1wiQvhAuIM27"){
 const calls=[];let posted=false;
 const product={original_invoice_number:collision?"CD87654321":invoice,original_invoice_date:20261019,
  original_description:"FAKE ITEM",quantity:1,unit_price:50,
  amount:50,tax:0,tax_type:1};
 const official={allowance_number:allowanceNumber,allowance_date:20261019,
  invoice_type:"D0401",invoice_status:99,allowance_type:2,
  buyer_identifier:collision?"87654321":"0000000000",buyer_name:"FAKE BUYER",
  total_amount:50,tax_amount:0,cancel_date:0,wait:[],product_item:[product]};
 return {calls,transport:async(url,options)=>{
  calls.push(url);
  assert.equal(options.method,"POST");
  assert.equal(options.redirect,"manual");
  const form=new URLSearchParams(options.body);
  assert.equal(form.get("sign"),
   createHash("md5").update(form.get("data")+form.get("time")+
    expectedKey).digest("hex"));
  if(url.endsWith("/invoice_query"))
   return Response.json({code:0,data:[invoiceRecord]});
  if(url.endsWith("/g0401")){
   assert.equal(JSON.parse(form.get("data"))[0].AllowanceNumber,allowanceNumber);
   if(!collision)posted=true;
   return Response.json({code:collision?4040161:0});
  }
  if(url.endsWith("/allowance_status")){
   const asked=JSON.parse(form.get("data"))[0].AllowanceNumber;
   assert.equal(asked,allowanceNumber);
   return Response.json({code:0,msg:"",data:[posted?{allowance_number:asked,type:"D0401",status:99,tax_amount:0,total_amount:50}:
    {allowance_number:asked,type:"NOT_FOUND",status:-1}]});
  }
  if(url.endsWith("/allowance_query")){
   assert.equal(JSON.parse(form.get("data")).allowance_number,allowanceNumber);
   return Response.json({code:0,data:official});
  }
  throw Error("Unexpected official URL");
 }};
}
async function fixture(){
 const sql=new DatabaseSync(":memory:");
 const migrations=readdirSync("migrations").filter(x=>/^\d{4}_.*\.sql$/.test(x)).sort();
 assert.equal(migrations.at(-1),"0024_allowance_approved_outcomes.sql");
 for(const f of migrations.filter(x=>x<"0014"))
  sql.exec(readFileSync("migrations/"+f,"utf8"));
 sql.prepare("INSERT INTO workspaces(workspace_id,display_name) VALUES(?,'Synthetic')").run(ws);
 for(const device of [devA,devB])
  sql.prepare(`INSERT INTO devices(device_id,workspace_id,display_name,
   status,employee_authority_state)
   VALUES(?,?,'Synthetic','active','cloud')`).run(device,ws);
 sql.exec(readFileSync("maintenance/retire-built-in-for-cyid-only.sql","utf8"));
 for(const f of migrations.filter(x=>x>="0014"))
  sql.exec(readFileSync("migrations/"+f,"utf8"));
 // Canonical schema19 is included above; all fixtures remain in memory.
 const appKey=await seal(context.encryptionKeyHex,ws,"amego",
   "SYNTHETIC_APP_KEY_DO_NOT_USE");
 sql.prepare(`INSERT INTO company_settings(
  workspace_id,seller_invoice,amego_app_key_ciphertext,revision,
  changed_by_employee_id,changed_by_device_id,changed_at)
  VALUES(?,'12345678',?,1,'manager',?,'2026-10-19T07:40:00.000Z')`)
  .run(ws,appKey,devB);
 // Canonical 0017/0018 were applied in the migration loop above.
 let beforeSend=null,loseReply=false,afterSend=null;
 const runD1=(query,args)=>{
  const total=()=>Number(sql.prepare("SELECT total_changes() AS n").get().n);
  const before=total();sql.prepare(query).run(...args);return {meta:{changes:total()-before}};
 };
 class Statement {
  constructor(q){this.q=q;this.args=[];}
  bind(...args){this.args=args;return this;}
  async first(){return sql.prepare(this.q).get(...this.args)??null;}
  async all(){return {results:sql.prepare(this.q).all(...this.args)};}
  async run(){
   if(this.q.includes("UPDATE allowance_number_ledger")&&beforeSend){
    const cb=beforeSend;beforeSend=null;cb();
   }
   const result=runD1(this.q,this.args);
   if(this.q.includes("UPDATE allowance_number_ledger")&&afterSend){
    const cb=afterSend;afterSend=null;cb();
   }
   if(this.q.includes("UPDATE allowance_number_ledger")&&loseReply){
    loseReply=false;throw new Error("lost response AFTER successful write");
   }
   return result;
  }
 }
 const db={prepare:q=>new Statement(q),async batch(parts){
  sql.exec("BEGIN IMMEDIATE");
  try{
   const result=parts.map(p=>(runD1(p.q,p.args)));
   sql.exec("COMMIT");return result;
  }catch(e){sql.exec("ROLLBACK");throw e;}
 }};
 async function prepare(id){
  await create(db,input(id),context,authority(employee));
  sql.prepare(`UPDATE allowance_applications SET status='review',revision=2,
   manager_actor_id='manager',actor_id='manager',updated_by_device_id=?,
   updated_at='2026-10-19T07:58:00.000Z' WHERE application_id=?`)
  .run(devB,id);
  const official=fakeOfficial();
  await approve(db,approvalTarget(id),context,authority(),
   official.transport,clock);
  assert.equal(official.count,1);
  const num=await reserve(db,reserveTarget(id),context,authority(),clock);
  assert.equal(num.status,"reserved");
  return sendTarget(id,num);
 }
 return {sql,db,prepare,close:()=>sql.close(),
  beforeSend:f=>beforeSend=f,afterSend:f=>afterSend=f,
  lostReply:()=>loseReply=true};
}

const rawDevA="cydev_"+"a".repeat(64),rawDevB="cydev_"+"b".repeat(64);
const hash=async(v)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
 new TextEncoder().encode(v))),b=>b.toString(16).padStart(2,"0")).join("");
const principal=(role,id)=>({workspaceId:"identity_workspace",employeeId:id,
 employeeNo:"1234",displayName:"Synthetic",workspaceRole:role,
 isIdentityAdmin:false,emailVerified:true,
 isWorkspaceSuperAdmin:role==="SUPER_ADMIN",credentialVersion:1,employeeRevision:1});
function config(db,user,allowanceFlag="true",schema="24"){
 return {DB:db,APP_ENV:"development",SCHEMA_VERSION:schema,
 ALLOWANCE_API_ENABLED:allowanceFlag,COMPANY_SETTINGS_KEY_HEX:context.encryptionKeyHex,
 CYID_ENABLED:"true",IDENTITY:{},
 IDENTITY_APPLICATION_ID:"CYINVOICE",IDENTITY_WORKSPACE_ID:"identity_workspace",
 IDENTITY_CYINVOICE_WORKSPACE_ID:ws,
 cyIdContext:{revalidate:async()=>user,verifiedEmail:async()=>"synthetic@example.invalid"}};
}
async function call(env,action,body={},token=rawDevA,context){
 const req=new Request("https://fake.invalid/v1/allowances/"+action,{
  method:"POST",headers:{"authorization":"Bearer "+token,
    "content-type":"application/json"},body:JSON.stringify({...action==="view"?{}:{employeeNo:"1234",password:"NOT_A_REAL_PASSWORD"},...body})});
 const res=await handle(req,env,context);
 assert.ok(res);
 return {status:res.status,body:await res.json()};
}
const f=await fixture();const {sql,db}=f;const savedFetch=globalThis.fetch;
try{
 sql.prepare("UPDATE devices SET token_hash=? WHERE device_id=?").run(await hash(rawDevA),devA);
 sql.prepare("UPDATE devices SET token_hash=? WHERE device_id=?").run(await hash(rawDevB),devB);
 const employee=config(db,principal("USER","employee"));const manager=config(db,principal("ADMIN","manager"));
 assert.equal((await call(config(db,principal("USER","employee"),"false"),"list")).status,503);
 assert.equal((await call(config(db,principal("USER","employee"),"true","20"),"list")).status,503);
 for(const action of ["preview","void-preview","review","reserve","send-once","reserve-after-collision","manual-review","attempt"])
  assert.equal((await call(manager,action,{applicationId:app1,expectedRevision:1})).status,410);
 assert.equal((await call(employee,"get",{applicationId:"bad"})).status,400);
 assert.equal((await call(employee,"list",{limit:51})).status,400);
 assert.equal((await call(employee,"list",{workspaceId:"ws_other"})).status,400);
 assert.equal((await call(employee,"list",{},"cydev_"+"c".repeat(64))).status,401);
 const created=await call(employee,"create",{...input(app1),workspaceId:undefined,deviceId:undefined});
 assert.equal(created.status,200);assert.equal(created.body.revision,1);
 assert.equal((await call(employee,"create",{...input(app1),workspaceId:undefined,deviceId:undefined})).status,409);
 const environmentFixture=await fixture();
 try {
 const environmentSql=environmentFixture.sql;
 for(const [device,raw] of [[devA,rawDevA],[devB,rawDevB]])
  environmentSql.prepare("UPDATE devices SET token_hash=? WHERE device_id=?").run(await hash(raw),device);
 const environmentEmployee=config(environmentFixture.db,principal("USER","employee"));
 const environmentManager=config(environmentFixture.db,principal("ADMIN","manager"));
 // APP_ENV is a deployment label; persisted business environment selects credentials.
 const prodId="application_production_environment";
 const prodCreate=await call(environmentEmployee,"create",{...input(prodId),environment:"production",workspaceId:undefined,deviceId:undefined});
 assert.equal(prodCreate.status,200,JSON.stringify(prodCreate));
 assert.equal(environmentSql.prepare("SELECT environment FROM allowance_applications WHERE application_id=?").get(prodId).environment,"production");
 const prodProvider=fakeOneShotProvider("P20261019001",false,"SYNTHETIC_APP_KEY_DO_NOT_USE");
 globalThis.fetch=prodProvider.transport;
 const prodDetail=await call(environmentManager,"detail",{applicationId:prodId,operation:"issue"},rawDevB);
 assert.equal(prodDetail.status,200,JSON.stringify(prodDetail));
 assert.equal(prodProvider.calls.length,0,"Detail reads frozen data without provider dependency");
 const testOnProdId="application_test_on_production_worker";
 const testOnProd=await call({...environmentEmployee,APP_ENV:"production"},"create",{...input(testOnProdId),workspaceId:undefined,deviceId:undefined});
 assert.equal(testOnProd.status,200,JSON.stringify(testOnProd));
 assert.equal(environmentSql.prepare("SELECT environment FROM allowance_applications WHERE application_id=?").get(testOnProdId).environment,"test");
 const issueIds=[],voidIds=[];
 for(let row=0;row<31;row++){
  const issueId="application_sync_"+String(row).padStart(2,"0"),voidId="void_application_sync_"+String(row).padStart(2,"0");
  assert.equal((await call(environmentEmployee,"create",{...input(issueId),workspaceId:undefined,deviceId:undefined})).status,200);
  assert.equal((await call(environmentEmployee,"void-create",{applicationId:voidId,environment:"test",allowanceNumber:"SYNC-"+row,
   originalInvoiceNumber:invoice,reason:"合成作廢原因"})).status,200);
  issueIds.push(issueId);voidIds.push(voidId);
 }
 const failedId=issueIds.at(-1),reviewId=issueIds.at(-2),readbackId=issueIds.at(-3),readbackReturnId=issueIds.at(-4);
 environmentSql.prepare(`UPDATE allowance_applications SET status='review',revision=2,manager_actor_id='review-owner',
  actor_id='review-owner',updated_by_device_id=? WHERE application_id=?`).run(devB,reviewId);
 for (const [id,code,stage] of [[failedId,"OFFICIAL_QUERY_FAILED","approval_official_check"],
   [reviewId,"ALLOWANCE_APPROVAL_COMPANY_CHANGED","approval_request_check"],
   [readbackId,"ALLOWANCE_APPROVAL_READBACK_REQUIRED","approval_save_started"],
   [readbackReturnId,"ALLOWANCE_APPROVAL_READBACK_REQUIRED","approval_save_started"]]){
  const requestId="synthetic_"+id;
  environmentSql.prepare("UPDATE allowance_applications SET execution_state='problem',last_error=?,request_id=? WHERE application_id=?")
   .run(code,requestId,id);
  for (const entry of [stage,"approval_failed"])
   environmentSql.prepare(`INSERT INTO allowance_execution_events
    (workspace_id,application_id,operation,stage,request_id,error_code,recorded_at) VALUES(?,?,'issue',?,?,?,?)`)
    .run(ws,id,entry,requestId,entry==="approval_failed"?code:"",time.toISOString());
 }
 environmentSql.prepare("UPDATE allowance_void_requests SET execution_state='problem',last_error='VOID_APPROVAL_FAILED' WHERE application_id=?")
  .run(voidIds.at(-1));
 const voidReadbackId=voidIds.at(-2);
 environmentSql.prepare("UPDATE allowance_void_requests SET execution_state='problem',last_error='VOID_APPROVAL_UNCONFIRMED_READBACK_ONLY' WHERE application_id=?")
  .run(voidReadbackId);
 // Approved but unfinished work is part of the cross-machine unclosed set;
 // approved completed rows are not (system-returned rows are covered by the pending-return test below).
 const approvedProcessingId=issueIds[0],approvedCompletedId=issueIds[1];
 const approvedProblemVoidId=voidIds[0],approvedCompletedVoidId=voidIds[1];
 const approveIssue=(id,state,error="")=>{
  environmentSql.prepare(`UPDATE allowance_applications SET status='review',revision=2,manager_actor_id='manager',actor_id='manager',updated_by_device_id=? WHERE application_id=?`).run(devB,id);
  environmentSql.prepare(`INSERT INTO allowance_execution_approvals(approval_id,application_id,workspace_id,reviewed_revision,request_hash,
   official_snapshot_hash,official_checked_at,manager_actor_id,manager_device_id,approved_at,valid_until_utc)
   SELECT 'grant_'||application_id,application_id,workspace_id,2,request_hash,?1,?2,'manager',?3,?2,'2099-01-01T00:00:00.000Z'
   FROM allowance_applications WHERE application_id=?4`).run("c".repeat(64),time.toISOString(),devB,id);
  environmentSql.prepare(`UPDATE allowance_applications SET status='approved',revision=3,actor_id='manager',updated_by_device_id=? WHERE application_id=?`).run(devB,id);
  environmentSql.prepare("UPDATE allowance_applications SET execution_state=?,last_error=? WHERE application_id=?").run(state,error,id);
 };
 const approveVoid=(id,state,error="")=>{
  environmentSql.prepare(`INSERT INTO allowance_void_approvals(application_id,workspace_id,request_hash,official_snapshot_hash,
   manager_actor_id,manager_device_id,approved_at,valid_until_utc)
   SELECT application_id,workspace_id,request_hash,?1,'manager',?2,?3,'2026-10-19T08:10:00.000Z'
   FROM allowance_void_requests WHERE application_id=?4`).run("c".repeat(64),devB,time.toISOString(),id);
  environmentSql.prepare(`UPDATE allowance_void_requests SET status='approved',revision=2,manager_actor_id='manager' WHERE application_id=?`).run(id);
  environmentSql.prepare("UPDATE allowance_void_requests SET execution_state=?,last_error=? WHERE application_id=?").run(state,error,id);
 };
 approveIssue(approvedProcessingId,"processing");
 approveIssue(approvedCompletedId,"completed");
 approveVoid(approvedProblemVoidId,"problem","AMEGO_UPLOAD_FAILED");
 approveVoid(approvedCompletedVoidId,"completed");
 const excludedUnclosed=[approvedCompletedId,approvedCompletedVoidId];
 const runtimeEnv={...environmentManager,API_VERSION:"1",IDENTITY_AUTHORITY:{invalidateCache:async body=>{
  assert.deepEqual(body.authorities,[]);
  return {workspaceId:"identity_workspace",applicationId:"CYINVOICE",available:true,invalidated:[]};
 }}};
 const sync=async (environment,token=rawDevB,allowanceIds=[])=>handleRuntimeSync(
  new Request("https://fake.invalid/v1/runtime/sync",{method:"POST",headers:{authorization:"Bearer "+token},
   body:JSON.stringify({synchronize:true,authorities:[],allowanceEnvironment:environment,allowanceIds})}),runtimeEnv);
 const testPending=await (await sync("test")).json();
 assert.equal(testPending.permissions.ok,true,JSON.stringify(testPending.permissions));
 assert.ok(testPending.allowanceCursors.issue&&testPending.allowanceCursors.void&&testPending.allowanceEventCursor>0);
 assert.equal(testPending.allowances.length,50);
 assert.deepEqual(new Set(testPending.unclosedAllowances.map(row=>row.application_id)),new Set([testOnProdId,...issueIds,...voidIds].filter(id=>!excludedUnclosed.includes(id))));
 const find=id=>testPending.unclosedAllowances.find(row=>row.application_id===id);
 assert.equal(find(approvedProcessingId).status,"approved");
 assert.equal(find(approvedProcessingId).execution_state,"processing");
 assert.equal(find(approvedProcessingId).progress,"主管已核准，程式自動配號中");
 assert.equal(find(approvedProblemVoidId).execution_state,"problem");
 assert.equal(find(approvedProblemVoidId).progress,"上傳財政部失敗");
 assert.equal(find(approvedProblemVoidId).operation,"void");
 assert.equal(find(failedId).originalInvoiceNumber,invoice);
 assert.equal(find(failedId).execution_state,"problem");
 assert.equal(find(failedId).approvalProblem.label,"核准未完成");
 assert.equal(find(failedId).approvalProblem.step,"向光貿查詢原發票");
 assert.match(find(failedId).approvalProblem.next,/任一主管重新核准/);
 assert.equal(find(voidIds.at(-1)).execution_state,"problem");
 // A stored unconfirmed approval on a still-pending row was proven unsaved by
 // the fenced failure write. It must never lock the application forever.
 assert.equal(find(readbackId).approvalProblem.label,"核准未完成");
 assert.equal(find(readbackId).approvalProblem.step,"寫入核准紀錄");
 assert.match(find(readbackId).approvalProblem.next,/任一主管重新核准/);
 assert.doesNotMatch(JSON.stringify(find(readbackId).approvalProblem),/只讀回|勿再次核准/);
 const readbackGuard={...environmentManager,ALLOWANCE_G0401_SEND_ENABLED:"true"};
 const readbackDetail=await call(readbackGuard,"detail",{applicationId:readbackId,operation:"issue"},rawDevB);
 assert.equal(readbackDetail.status,200,JSON.stringify(readbackDetail));
 assert.equal(readbackDetail.body.canApprove,true,"An unsaved approval can be approved again");
 assert.equal(readbackDetail.body.canWithdraw,true,"An unsaved approval can still be returned");
 const retryProvider=fakeOneShotProvider("A20261019001");globalThis.fetch=retryProvider.transport;
 const retried=await call(readbackGuard,"approve",{applicationId:readbackId,expectedRevision:1},rawDevB);
 assert.equal(retried.status,200,JSON.stringify(retried));
 assert.equal(retried.body.executionState,"completed");
 assert.equal(retryProvider.calls.filter(x=>x.endsWith("/g0401")).length,1,"Retry sends exactly once");
 assert.equal(environmentSql.prepare("SELECT COUNT(*) AS n FROM allowance_execution_approvals WHERE application_id=?").get(readbackId).n,1);
 assert.equal((await call(readbackGuard,"approve",{applicationId:readbackId,expectedRevision:1},rawDevB)).status,409,"No second approval after a grant exists");
 assert.equal(retryProvider.calls.filter(x=>x.endsWith("/g0401")).length,1);
 const readbackReturn=await call(environmentEmployee,"withdraw",
  {applicationId:readbackReturnId,operation:"issue",reason:"合成退回",expectedRevision:1},rawDevA);
 assert.equal(readbackReturn.status,200,"The requester can return an application whose approval was not saved");
 assert.equal(find(voidReadbackId).approvalProblem.label,"核准未完成");
 assert.equal(find(voidReadbackId).approvalProblem.step,"寫入核准紀錄");
 const voidReadbackDetail=await call(environmentManager,"detail",{applicationId:voidReadbackId,operation:"void"},rawDevB);
 assert.equal(voidReadbackDetail.status,200,JSON.stringify(voidReadbackDetail));
 assert.equal(voidReadbackDetail.body.canApprove,true);assert.equal(voidReadbackDetail.body.canWithdraw,true);
 const voidReadbackReturn=await call(environmentManager,"withdraw",
  {applicationId:voidReadbackId,operation:"void",reason:"合成退回",expectedRevision:1},rawDevB);
 assert.equal(voidReadbackReturn.status,200,"An unsaved void approval can still be returned");
 globalThis.fetch=prodProvider.transport;
 const otherReviewer={...readbackGuard,cyIdContext:{...readbackGuard.cyIdContext,
  employeeDisplay:async id=>{assert.equal(id,"review-owner");return "1235 合成主管";}}};
 assert.equal((await call(otherReviewer,"approve",{applicationId:reviewId,expectedRevision:2},rawDevB)).body.error.code,
  "ALLOWANCE_APPROVAL_REVIEWER_REQUIRED");
 const reviewerDetail=await call(otherReviewer,"detail",{applicationId:reviewId,operation:"issue"},rawDevB);
 assert.equal(reviewerDetail.body.canApprove,false);
 assert.ok(reviewerDetail.body.rows.some(row=>row.label==="覆核主管"&&row.value==="1235 合成主管"));
 assert.ok(reviewerDetail.body.rows.some(row=>row.label==="下一步"&&row.value.includes("1235 合成主管")));
 const originalReviewer=config(environmentFixture.db,principal("ADMIN","review-owner"));
 assert.equal((await call(originalReviewer,"detail",{applicationId:reviewId,operation:"issue"},rawDevB)).body.canApprove,true);
 assert.deepEqual((await (await sync("production")).json()).unclosedAllowances.map(row=>row.application_id),[prodId]);
 assert.equal((await sync("test","cydev_"+"c".repeat(64))).status,401);
 assert.equal((await sync("other")).status,400);
 assert.ok(!("unclosedAllowances" in await (await sync(undefined)).json()),"Clients without the additive field retain the existing payload");
 const returnedAcrossDevices=await call(environmentManager,"withdraw",
  {applicationId:testOnProdId,operation:"issue",reason:"合成退回",expectedRevision:1},rawDevB);
 assert.equal(returnedAcrossDevices.status,200,JSON.stringify(returnedAcrossDevices));
 const reconciled=await (await sync("test",rawDevA,[testOnProdId])).json();
 assert.equal(reconciled.allowances.find(row=>row.application_id===testOnProdId)?.status,"withdrawn");
 assert.ok(!reconciled.unclosedAllowances.some(row=>row.application_id===testOnProdId));
 const staleReturn=await call(environmentManager,"withdraw",
  {applicationId:testOnProdId,operation:"issue",reason:"合成退回",expectedRevision:1},rawDevB);
 assert.equal(staleReturn.status,409);
 assert.equal(prodProvider.calls.length,0,"Refreshing and returning cross-device pending work never calls AMEGO");

 } finally {environmentFixture.close();}

 assert.equal((await call(config(db,principal("USER","another")),"get",{applicationId:app1})).status,404);
 assert.equal((await call(employee,"detail",{applicationId:app1,operation:"issue"})).status,200,"Requester can read own pending detail");
 assert.notEqual((await call(config(db,principal("USER","another")),"detail",{applicationId:app1,operation:"issue"})).status,200);
 const provider=fakeOneShotProvider("A20261019001");globalThis.fetch=provider.transport;
 const detail=await call(manager,"detail",{applicationId:app1,operation:"issue"},rawDevB);
 assert.equal(detail.status,200);assert.equal(provider.calls.length,0);
 assert.ok(detail.body.tables.some(r=>r.title==="本次折讓商品"));

 assert.ok(detail.body.rows.some(r=>r.label==="申請員工"&&r.value==="1234 Synthetic"));
 assert.ok(detail.body.rows.some(r=>r.label==="覆核主管"&&r.value==="尚未核准"));
 assert.deepEqual(sql.prepare("SELECT status,revision FROM allowance_applications WHERE application_id=?").get(app1),Object.assign(Object.create(null),{status:"open",revision:1}));
 assert.equal((await call(manager,"approve",{applicationId:app1,expectedRevision:1},rawDevB)).status,503);
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM allowance_execution_approvals").get().n,0);
 manager.ALLOWANCE_G0401_SEND_ENABLED="true";
 const approved=await call(manager,"approve",{applicationId:app1,expectedRevision:1},rawDevB);
 assert.equal(approved.status,200,JSON.stringify(approved));assert.equal(approved.body.executionState,"completed");
 const approvedDetail=await call(manager,"detail",{applicationId:app1,operation:"issue"},rawDevB);
 assert.equal(approvedDetail.status,200);
 assert.ok(approvedDetail.body.rows.some(r=>r.label==="覆核主管"&&r.value==="1234 Synthetic"));
 const historyQuery={operation:"issue",allowanceNumber:"A20261019001",originalInvoiceNumber:invoice,environment:"test"};
 const historyDetail=await call({...manager,cyIdContext:undefined},"view",historyQuery,rawDevB);
 assert.equal(historyDetail.status,200,JSON.stringify(historyDetail));
 assert.equal(historyDetail.body.applicationId,app1);
 for(const label of ["申請員工","覆核主管","折讓原因","本次折讓商品"])
  assert.deepEqual(historyDetail.body.rows.find(r=>r.label===label),approvedDetail.body.rows.find(r=>r.label===label));
 assert.equal((await call(employee,"detail",historyQuery)).status,403);
 assert.equal((await call(manager,"detail",{...historyQuery,originalInvoiceNumber:"CD87654321"},rawDevB)).status,404);
 assert.equal((await call(manager,"detail",{...historyQuery,environment:"production"},rawDevB)).status,404);
 assert.equal((await call({...employee,ALLOWANCE_G0401_SEND_ENABLED:"true"},"approve",{applicationId:app1,expectedRevision:1})).status,403);
 assert.equal(provider.calls.filter(x=>x.endsWith("/g0401")).length,1);
 assert.equal((await call(manager,"approve",{applicationId:app1,expectedRevision:1},rawDevB)).status,409);
 assert.equal(provider.calls.filter(x=>x.endsWith("/g0401")).length,1);
 const state=await call(employee,"status",{applicationId:app1});assert.equal(state.body.officiallyConfirmed,true);
 assert.ok(sql.prepare("SELECT authority_snapshot FROM allowance_execution_approvals WHERE application_id=?").get(app1).authority_snapshot);
 // Manager cancellation retains the immutable grant and reserved number.
 const cancelledId="application_cancel_unsent";
 await f.prepare(cancelledId);
 const manager22=config(db,principal("ADMIN","manager"),"true","24");
 const returnInput={applicationId:cancelledId,expectedRevision:3,operation:"issue",reason:"合成退回原因"};
 const ownId="application_requester_return";
 assert.equal((await call(employee,"create",{...input(ownId),workspaceId:undefined,deviceId:undefined},rawDevA)).status,200);
 assert.equal((await call(config(db,principal("USER","another")),"withdraw",{...returnInput,applicationId:ownId,expectedRevision:1})).status,409,"Another employee cannot return someone else's application");
 assert.equal((await call(employee,"withdraw",{...returnInput,applicationId:ownId,expectedRevision:1,reason:"長".repeat(21)})).status,400);
 assert.equal((await call(employee,"withdraw",{...returnInput,applicationId:ownId,expectedRevision:1,reason:"換\n行"})).status,400);
 assert.equal((await call({...employee,ALLOWANCE_G0401_SEND_ENABLED:"true"},"approve",{applicationId:ownId,expectedRevision:1})).status,403,"Own requester cannot approve");
 assert.equal((await call(employee,"withdraw",{...returnInput,applicationId:ownId,expectedRevision:1,reason:"長".repeat(20)})).status,200,"Owner can withdraw with a 20-character reason");
 assert.equal((await call(employee,"withdraw",{...returnInput,applicationId:ownId,expectedRevision:1})).status,409,"No repeated withdrawal");
 assert.equal((await call(employee,"withdraw",{...returnInput,applicationId:cancelledId})).status,409,"Requester cannot withdraw an approved application");
 const selfId="application_manager_own_return";
 assert.equal((await call(manager22,"create",{...input(selfId),workspaceId:undefined,deviceId:undefined},rawDevB)).status,200);
 assert.equal((await call(manager22,"detail",{applicationId:selfId,operation:"issue"},rawDevB)).status,200);
 assert.equal((await call(manager22,"withdraw",{...returnInput,applicationId:selfId,expectedRevision:1},rawDevB)).status,200,"Manager keeps return on own application");
 assert.equal((await call(manager22,"withdraw",returnInput,rawDevB)).status,409,"Approval removes return immediately, even before sending");
 assert.equal(sql.prepare("SELECT status FROM allowance_number_ledger WHERE application_id=?").get(cancelledId).status,"reserved");
 const pendingId="application_pending_return";
 assert.equal((await call(employee,"create",{...input(pendingId),workspaceId:undefined,deviceId:undefined},rawDevA)).status,200);
 assert.equal((await call(manager22,"withdraw",{...returnInput,applicationId:pendingId,expectedRevision:1,reason:""},rawDevB)).status,400);
 const returned=await call(manager22,"withdraw",{...returnInput,applicationId:pendingId,expectedRevision:1},rawDevB);
 assert.equal(returned.status,200,JSON.stringify(returned));
 const decision=sql.prepare("SELECT status,return_ciphertext FROM allowance_applications WHERE application_id=?").get(pendingId);
 assert.equal(decision.status,"withdrawn");assert.ok(!decision.return_ciphertext.includes("合成退回原因"));
 const returnedView=await call(manager22,"view",{applicationId:pendingId,operation:"issue"},rawDevB);
 assert.equal(returnedView.status,200,JSON.stringify(returnedView));
 assert.ok(returnedView.body.rows.some(r=>r.label==="退回原因"&&r.value==="合成退回原因"));
 assert.equal(returnedView.body.canWithdraw,false);
 assert.ok(returnedView.body.rows.some(r=>r.label==="退回主管"),"a manager return keeps the 退回主管 row");
 assert.ok(!returnedView.body.rows.some(r=>r.label==="退回者"));
 // Approve / void-approve need schema 24; schema 23 gets a fixed update-required answer before anything else.
 for(const flags of [{},{ALLOWANCE_G0401_SEND_ENABLED:"true",ALLOWANCE_G0501_SEND_ENABLED:"true"}]){
  const old=await call({...config(db,principal("ADMIN","manager"),"true","23"),...flags},"approve",{applicationId:pendingId,expectedRevision:1},rawDevB);
  assert.equal(old.status,503);assert.equal(old.body.error.code,"ALLOWANCE_EXECUTION_UPDATE_REQUIRED");
  const oldVoid=await call({...config(db,principal("ADMIN","manager"),"true","23"),...flags},"void-approve",{applicationId:"void_any_id_01",expectedRevision:1},rawDevB);
  assert.equal(oldVoid.status,503);assert.equal(oldVoid.body.error.code,"ALLOWANCE_EXECUTION_UPDATE_REQUIRED");
 }
 // A system return (AMEGO refused the approved request) is shown as 退回者 = 系統（依光貿回覆）.
 const systemId="application_system_return";await f.prepare(systemId);
 await returnApprovedRequest(db,context,{workspaceId:ws,applicationId:systemId},"issue","光貿回覆 4040171：折讓金額已大於原發票開立金額；申請已退回結案。","AMEGO_4040171","request_system",clock);
 const systemView=await call(manager22,"view",{applicationId:systemId,operation:"issue"},rawDevB);
 assert.equal(systemView.status,200,JSON.stringify(systemView));
 assert.ok(systemView.body.rows.some(r=>r.label==="退回者"&&r.value==="系統（依光貿回覆）"));
 assert.ok(!systemView.body.rows.some(r=>r.label==="退回主管"));
 assert.ok(systemView.body.rows.some(r=>r.label==="退回原因"&&/4040171/.test(r.value)));
 assert.equal(systemView.body.canWithdraw,false);assert.equal(systemView.body.status,"withdrawn");
 assert.equal(sql.prepare("SELECT actor_id FROM allowance_applications WHERE application_id=?").get(systemId).actor_id,"system");
 // The return closed the request and released the original-invoice send fence: a NEW application for the
 // same original invoice can be created through the route, approved and sent, while the returned row stays closed.
 const reuseId="application_after_system_return";
 const reuseCreate=await call(employee,"create",{...input(reuseId),workspaceId:undefined,deviceId:undefined},rawDevA);
 assert.equal(reuseCreate.status,200,JSON.stringify(reuseCreate));
 const reuseFetch=globalThis.fetch,reuseProvider=fakeOneShotProvider("A20261019"+String(sql.prepare("SELECT COALESCE(MAX(sequence),0)+1 AS n FROM allowance_number_ledger WHERE allowance_day='20261019'").get().n).padStart(3,"0"));globalThis.fetch=reuseProvider.transport;
 try{
  const reuseApprove=await call({...manager22,ALLOWANCE_G0401_SEND_ENABLED:"true"},"approve",{applicationId:reuseId,expectedRevision:1},rawDevB);
  assert.equal(reuseApprove.status,200,JSON.stringify(reuseApprove));
  assert.equal(reuseApprove.body.executionState,"completed","the new application sends: the returned one no longer holds the invoice");
  assert.equal(reuseProvider.calls.filter(x=>x.endsWith("/g0401")).length,1);
 }finally{globalThis.fetch=reuseFetch;}
 assert.equal(sql.prepare("SELECT status FROM allowance_applications WHERE application_id=?").get(systemId).status,"withdrawn","the returned application stays closed");
 // The system return stays a company problem until an administrator acknowledges it.
 assert.ok(systemView.body.rows.some(r=>r.label==="退回確認"&&r.value==="待管理員確認"));
 assert.equal(systemView.body.canAcknowledgeReturn,false,"device view carries no administrator");
 const systemDetail=await call(manager22,"detail",{applicationId:systemId,operation:"issue"},rawDevB);
 assert.equal(systemDetail.body.canAcknowledgeReturn,true);
 assert.ok(systemDetail.body.rows.some(r=>r.label==="退回確認"&&r.value==="待管理員確認"));
 assert.equal((await call(config(db,principal("USER","employee")),"detail",{applicationId:systemId,operation:"issue"},rawDevA)).body?.canAcknowledgeReturn??false,false);
 const ackRuntime={...manager22,API_VERSION:"1",IDENTITY_AUTHORITY:{invalidateCache:async()=>({workspaceId:"identity_workspace",applicationId:"CYINVOICE",available:true,invalidated:[]})}};
 const ackSync=async(ids=[])=>(await handleRuntimeSync(new Request("https://fake.invalid/v1/runtime/sync",{method:"POST",headers:{authorization:"Bearer "+rawDevB},
  body:JSON.stringify({synchronize:true,authorities:[],allowanceEnvironment:"test",allowanceIds:ids})}),ackRuntime)).json();
 const pendingSync=await ackSync([systemId]);
 const pendingRow=pendingSync.pendingReturnAcknowledgements.find(r=>r.application_id===systemId);
 assert.ok(pendingRow,"system return is listed until acknowledged");
 assert.equal(pendingRow.status,"withdrawn");assert.equal(pendingRow.operation,"issue");
 assert.equal(pendingRow.originalInvoiceNumber,invoice);
 assert.match(pendingRow.progress,/^光貿拒絕，系統已退回結案：.*4040171/);
 assert.ok(!pendingSync.unclosedAllowances.some(r=>r.application_id===systemId),"never mixed into the open work list");
 assert.equal(pendingSync.allowances.find(r=>r.application_id===systemId).returnAcknowledgementRequired,true);
 assert.ok(!pendingSync.pendingReturnAcknowledgements.some(r=>r.application_id===pendingId),"a manual return is never listed");
 assert.ok(!(pendingSync.allowances.find(r=>r.application_id===pendingId)?.returnAcknowledgementRequired));
 // Only administrators acknowledge; manual and unreturned rows are not pending.
 const ackBody={applicationId:systemId,operation:"issue"};
 const denied=await call(config(db,principal("USER","employee")),"return-acknowledge",ackBody,rawDevA);
 assert.equal(denied.status,403);assert.equal(denied.body.error.code,"MANAGER_REQUIRED");
 assert.equal((await call(manager22,"return-acknowledge",{...ackBody,applicationId:pendingId},rawDevB)).body.error.code,"RETURN_ACK_NOT_PENDING");
 assert.equal((await call(manager22,"return-acknowledge",{...ackBody,applicationId:cancelledId},rawDevB)).status,409);
 assert.equal((await call(manager22,"return-acknowledge",{...ackBody,applicationId:"application_does_not_exist"},rawDevB)).status,404);
 assert.equal((await call(manager22,"return-acknowledge",{...ackBody,operation:"other"},rawDevB)).status,400);
 assert.equal((await call(manager22,"return-acknowledge",{...ackBody,extra:1},rawDevB)).status,400);
 assert.equal((await call(config(db,principal("ADMIN","manager"),"true","23"),"return-acknowledge",ackBody,rawDevB)).body.error.code,"ALLOWANCE_EXECUTION_UPDATE_REQUIRED");
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM allowance_return_acknowledgements").get().n,0);
 const acked=await call(manager22,"return-acknowledge",ackBody,rawDevB);
 assert.equal(acked.status,200,JSON.stringify(acked));assert.deepEqual(acked.body,{ok:true,applicationId:systemId,operation:"issue",acknowledged:true});
 assert.equal((await call(manager22,"return-acknowledge",ackBody,rawDevB)).status,200,"idempotent");
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM allowance_return_acknowledgements").get().n,1);
 assert.equal(sql.prepare("SELECT device_id FROM allowance_return_acknowledgements").get().device_id,devB);
 const ackedSync=await ackSync([systemId]);
 assert.ok(!ackedSync.pendingReturnAcknowledgements.some(r=>r.application_id===systemId));
 assert.ok(!ackedSync.allowances.find(r=>r.application_id===systemId).returnAcknowledgementRequired);
 const ackedView=await call(manager22,"detail",{applicationId:systemId,operation:"issue"},rawDevB);
 assert.ok(/已確認$/.test(ackedView.body.rows.find(r=>r.label==="退回確認").value));assert.equal(ackedView.body.canAcknowledgeReturn,false);
 assert.throws(()=>sql.prepare("UPDATE allowance_return_acknowledgements SET actor_id='x'").run(),/PERMANENT/);
 assert.throws(()=>sql.prepare("DELETE FROM allowance_return_acknowledgements").run(),/PERMANENT/);
 assert.throws(()=>sql.prepare("INSERT INTO allowance_return_acknowledgements VALUES('issue',?,?,'m','d','2026-10-19T08:00:00.000Z')").run(pendingId,ws),/ACK_SOURCE_INVALID/,"a manual return cannot be acknowledged");
 assert.throws(()=>sql.prepare("INSERT INTO allowance_return_acknowledgements VALUES('void','application_does_not_exist',?,'m','d','2026-10-19T08:00:00.000Z')").run(ws),/ACK_SOURCE_INVALID/);
 // A system-returned void (status stays approved) is listed and acknowledged the same way.
 const sysVoid="void_system_return_01";
 assert.equal((await call(employee,"void-create",{applicationId:sysVoid,environment:"test",allowanceNumber:"ALW-SYSVOID",originalInvoiceNumber:invoice,reason:"合成作廢原因"})).status,200);
 assert.throws(()=>sql.prepare("INSERT INTO allowance_return_acknowledgements VALUES('void',?,?,'m','d','2026-10-19T08:00:00.000Z')").run(sysVoid,ws),/ACK_SOURCE_INVALID/,"an open void cannot be acknowledged");
 const keepFetch=globalThis.fetch;
 globalThis.fetch=async(url)=>{
  if(url.endsWith("/invoice_query"))return Response.json({code:0,data:[invoiceRecord]});
  if(url.endsWith("/allowance_status"))return Response.json({code:0,data:{"ALW-SYSVOID":{type:"D0401",status:99}}});
  if(url.endsWith("/allowance_query"))return Response.json({code:0,data:{allowance_number:"ALW-SYSVOID",invoice_type:"D0401",invoice_status:99,
   allowance_type:2,cancel_date:0,buyer_identifier:"0000000000",buyer_name:"FAKE BUYER",total_amount:50,tax_amount:0,wait:[],
   product_item:[{original_invoice_number:invoice,original_invoice_date:20261019,original_description:"FAKE ITEM",quantity:1,unit_price:50,amount:50,tax:0,tax_type:1}]}});
  if(url.endsWith("/g0501"))return Response.json({code:4050135});
  throw new Error("unexpected financial transport");
 };
 try{
  const sd=await call(manager,"detail",{applicationId:sysVoid,operation:"void"},rawDevB);
  assert.equal(sd.status,200,JSON.stringify(sd));
  const sa=await call({...manager,ALLOWANCE_G0501_SEND_ENABLED:"true"},"void-approve",{applicationId:sysVoid,expectedRevision:1,requestHash:sd.body.requestHash,expectedOfficialSnapshotHash:sd.body.officialSnapshotHash},rawDevB);
  assert.equal(sa.status,200,JSON.stringify(sa));
 }finally{globalThis.fetch=keepFetch;}
 assert.equal(sql.prepare("SELECT last_error FROM allowance_void_requests WHERE application_id=?").get(sysVoid).last_error,"AMEGO_4050135");
 const voidPendingSync=await ackSync();
 const voidPending=voidPendingSync.pendingReturnAcknowledgements.find(r=>r.application_id===sysVoid);
 assert.ok(voidPending);assert.equal(voidPending.operation,"void");assert.equal(voidPending.allowanceNumber,"ALW-SYSVOID");
 assert.match(voidPending.progress,/4050135/);
 assert.equal((await call(manager22,"return-acknowledge",{applicationId:sysVoid,operation:"void"},rawDevB)).status,200);
 assert.ok(!(await ackSync()).pendingReturnAcknowledgements.some(r=>r.application_id===sysVoid));
 assert.equal((await call({...manager22,ALLOWANCE_G0401_SEND_ENABLED:"true"},"approve",{applicationId:pendingId,expectedRevision:2},rawDevB)).status,409);
 const sendingId="application_cancel_sending";await f.prepare(sendingId);
 sql.prepare("UPDATE allowance_number_ledger SET status='sending' WHERE application_id=?").run(sendingId);
 assert.equal((await call(manager22,"withdraw",{applicationId:sendingId,expectedRevision:3,reason:"合成退回原因",operation:"issue"},rawDevB)).status,409);
 assert.throws(()=>sql.prepare("UPDATE allowance_applications SET status='withdrawn',revision=4 WHERE application_id=?").run(sendingId),/TRANSITION_INVALID/);
 let voided=false,voidPosts=0;
 globalThis.fetch=async(url,options)=>{
  if(url.endsWith("/invoice_query"))return Response.json({code:0,data:[invoiceRecord]});
  if(url.endsWith("/allowance_status"))return Response.json({code:0,data:{"ALW-001":{type:voided?"D0501":"D0401",status:99}}});
  if(url.endsWith("/allowance_query"))return Response.json({code:0,data:{allowance_number:"ALW-001",invoice_type:voided?"D0501":"D0401",invoice_status:99,
   allowance_type:2,cancel_date:voided?20261022:0,buyer_identifier:"0000000000",buyer_name:"FAKE BUYER",total_amount:50,tax_amount:0,wait:[],
   product_item:[{original_invoice_number:invoice,original_invoice_date:20261019,original_description:"FAKE ITEM",quantity:1,unit_price:50,amount:50,tax:0,tax_type:1}]}});
  if(url.endsWith("/g0501")){voidPosts++;voided=true;return Response.json({code:0});}
  throw new Error("unexpected financial transport");
 };
 const voidId="void_route_synthetic_01";
 assert.equal((await call(employee,"void-create",{applicationId:voidId,environment:"test",allowanceNumber:"ALW-001",originalInvoiceNumber:invoice,reason:"SYNTHETIC RETURN"})).status,200);
 const returnedVoid="void_pending_return_01";
 assert.equal((await call(employee,"void-create",{applicationId:returnedVoid,environment:"test",allowanceNumber:"ALW-RETURN",originalInvoiceNumber:invoice,reason:"合成作廢原因"})).status,200);
 const voidReturn={applicationId:returnedVoid,operation:"void",expectedRevision:1,reason:"合成主管退回"};
 assert.equal((await call(manager,"withdraw",voidReturn,rawDevB)).status,200);
 const voidRead=await call(employee,"void-status",{applicationId:returnedVoid});
 assert.equal(voidRead.body.status,"withdrawn");assert.equal(voidRead.body.officiallyConfirmed,false);
 const voidView=await call({...manager,cyIdContext:undefined},"view",{applicationId:returnedVoid,operation:"void"},rawDevB);
 assert.equal(voidView.status,200,JSON.stringify(voidView));assert.ok(voidView.body.rows.some(row=>row.label==="退回原因"&&row.value==="合成主管退回"));
 assert.equal((await call({...manager,ALLOWANCE_G0501_SEND_ENABLED:"true"},"void-approve",{applicationId:returnedVoid,expectedRevision:1},rawDevB)).status,409);
 assert.equal(voidPosts,0);
 const vd=await call(manager,"detail",{applicationId:voidId,operation:"void"},rawDevB);
 assert.equal(vd.status,200);assert.ok(vd.body.rows.some(r=>r.label==="原折讓商品"));
 const body={applicationId:voidId,expectedRevision:1,requestHash:vd.body.requestHash,expectedOfficialSnapshotHash:vd.body.officialSnapshotHash};
 assert.equal((await call(manager,"void-approve",body,rawDevB)).status,503);
 manager.ALLOWANCE_G0501_SEND_ENABLED="true";
 const voidResult=await call(manager,"void-approve",body,rawDevB);
 assert.equal(voidResult.status,200);assert.equal(voidResult.body.executionState,"completed");assert.equal(voidPosts,1);
 assert.equal((await call(employee,"void-status",{applicationId:voidId})).body.officiallyConfirmed,true);
 assert.equal((await call(manager,"detail",{applicationId:voidId,operation:"void"},rawDevB)).status,200,"completed details remain readable");
 // Long histories are paged, never truncated to the first/last arbitrary slice.
 for(let i=0;i<205;i++)sql.prepare(`INSERT INTO allowance_execution_events(workspace_id,application_id,operation,stage,request_id,recorded_at)
  VALUES(?,?,'issue','synthetic','request_synthetic',?)`).run(ws,app1,time.toISOString());
 let cursor=0,total=0;for(;;){
  const page=await call(manager,"diagnostics",{applicationId:app1,operation:"issue",afterEventId:cursor},rawDevB);
  assert.equal(page.status,200);assert.ok(page.body.events.length<=100);total+=page.body.events.length;
  assert.ok(!JSON.stringify(page.body).includes("SYNTHETIC_APP_KEY_DO_NOT_USE"));
  if(!page.body.hasMore)break;assert.ok(page.body.nextEventId>cursor);cursor=page.body.nextEventId;
 }
 assert.ok(total>205);
 // Actual same-Device grant -> response -> background lifecycle. No live session retained.
 const same=await fixture();
 try {
  for(const [device,raw] of [[devA,rawDevA],[devB,rawDevB]])
   same.sql.prepare("UPDATE devices SET token_hash=? WHERE device_id=?").run(await hash(raw),device);
  const user=config(same.db,principal("USER","employee"));
  const admin={...config(same.db,principal("ADMIN","manager")),ALLOWANCE_G0401_SEND_ENABLED:"true",
   IDENTITY_AUTHORITY:{invalidateCache:async()=>({workspaceId:"identity_workspace",applicationId:"CYINVOICE",available:true,invalidated:[]})}};
  const sameId="application_same_device_background";
  assert.equal((await call(user,"create",{...input(sameId),workspaceId:undefined,deviceId:undefined},rawDevA)).status,200);
  const slow=fakeOneShotProvider("A20261019001");let release;
  const gate=new Promise(resolve=>{release=resolve;});
  globalThis.fetch=async(url,options)=>{if(url.endsWith("/g0401"))await gate;return slow.transport(url,options);};
  const pending=[];
  const ack=await call(admin,"approve",{applicationId:sameId,expectedRevision:1},rawDevA,{waitUntil:p=>pending.push(p)});
  assert.equal(ack.status,200,JSON.stringify(ack));assert.equal(ack.body.executionState,"processing");
  assert.equal(same.sql.prepare("SELECT status FROM allowance_applications WHERE application_id=?").get(sameId).status,"approved");
  assert.equal(same.sql.prepare("SELECT COUNT(*) AS n FROM allowance_execution_approvals WHERE application_id=?").get(sameId).n,1);
  const staleApprove=await call(admin,"approve",{applicationId:sameId,expectedRevision:1},rawDevB);
  assert.equal(staleApprove.status,409);
  const duringSend=same.sql.prepare("SELECT execution_state,last_error FROM allowance_applications WHERE application_id=?").get(sameId);
  assert.equal(duringSend.execution_state,"processing","Losing device cannot replace a winning device's execution state");
  assert.equal(duringSend.last_error,"");
  admin.cyIdContext.revalidate=async()=>{throw new Error("LIVE_SESSION_ALREADY_CLOSED");};
  release();await Promise.all(pending);
  assert.equal(slow.calls.filter(x=>x.endsWith("/g0401")).length,1);
  assert.equal(same.sql.prepare("SELECT execution_state FROM allowance_applications WHERE application_id=?").get(sameId).execution_state,"completed");
  // Pre-approval failure must keep open revision1, record the stage and classify a problem.
  const failId="application_preapproval_failure";
  assert.equal((await call(user,"create",{...input(failId),workspaceId:undefined,deviceId:undefined},rawDevA)).status,200);
  const failAdmin={...config(same.db,principal("ADMIN","manager")),ALLOWANCE_G0401_SEND_ENABLED:"true"};
  // Detail failures return safe diagnostics but do not save an approval failure,
  // alter execution state, create grants/ledger entries, or send a transaction.
  const detailId="application_detail_read_failure";
  assert.equal((await call(user,"create",{...input(detailId),workspaceId:undefined,deviceId:undefined},rawDevA)).status,200);
  const beforeDetail=same.sql.prepare("SELECT * FROM allowance_applications WHERE application_id=?").get(detailId);
  const beforeEvents=same.sql.prepare("SELECT COUNT(*) AS n FROM allowance_execution_events WHERE application_id=?").get(detailId).n;
  let detailCalls=0;
  globalThis.fetch=async()=>{detailCalls++;throw new TypeError("TLS handshake failed SECRET_RAW_PROVIDER_PAYLOAD");};
  const detailFailure=await call(failAdmin,"detail",{applicationId:detailId,operation:"issue"},rawDevA);
  assert.equal(detailFailure.status,200,JSON.stringify(detailFailure));assert.equal(detailCalls,0);
  assert.ok(detailFailure.body.tables.some(table=>table.title==="本次折讓商品"));
  assert.deepEqual(same.sql.prepare("SELECT * FROM allowance_applications WHERE application_id=?").get(detailId),beforeDetail);
  assert.equal(same.sql.prepare("SELECT COUNT(*) AS n FROM allowance_execution_events WHERE application_id=?").get(detailId).n,beforeEvents);
  for(const table of ["allowance_execution_approvals","allowance_number_ledger"])
   assert.equal(same.sql.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE application_id=?`).get(detailId).n,0);
  globalThis.fetch=async()=>{throw new Error("SECRET_RAW_PROVIDER_PAYLOAD");};
  const rejected=await call(failAdmin,"approve",{applicationId:failId,expectedRevision:1},rawDevA);
  assert.equal(rejected.status,409);assert.equal(rejected.body.error.stage,"approval_official_check");
  const failedState=same.sql.prepare("SELECT status,revision,execution_state,last_error FROM allowance_applications WHERE application_id=?").get(failId);
  assert.equal(failedState.status,"open");assert.equal(failedState.revision,1);assert.equal(failedState.execution_state,"problem");
  assert.equal(same.sql.prepare("SELECT COUNT(*) AS n FROM allowance_execution_approvals WHERE application_id=?").get(failId).n,0);
  const events=same.sql.prepare("SELECT stage,error_code FROM allowance_execution_events WHERE application_id=? ORDER BY event_id").all(failId);
  assert.ok(events.some(x=>x.stage==="approval_failed"));assert.ok(!JSON.stringify(events).includes("SECRET_RAW_PROVIDER_PAYLOAD"));
 } finally {same.close();}
 console.log("Allowance HTTP ACL, view/cancel without mutation, one approval including send, default-off gates and complete paged diagnostics passed.");
}finally{globalThis.fetch=savedFetch;f.close();}
