import assert from "node:assert/strict";
import {readFileSync,readdirSync,mkdtempSync,copyFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,dirname} from "node:path";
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
const {executeApprovedCloudAllowance:execute,approvedExecutionAuthority,resumeApprovedCloudAllowances}=await bundle("allowance-one-shot-coordinator.ts");
const {approveCloudAllowanceAfterOfficialProof:approve}=
 await bundle("allowance-manager-approval.ts");
const {reserveApprovedCloudAllowanceNumber:reserve,
 reserveCloudAllowanceAfterExternalCollision:reserveCollision}=
 await bundle("allowance-number-reservation.ts");
const {createEncryptedCloudAllowance:create}=await bundle("allowance-frozen-store.ts");
const {encryptCompanyBusinessData:seal,changeCompanySettings}=await bundle("company-settings.ts");

const ws="ws_c3c2",devA="dev_11111111-1111-4111-8111-111111111111",
 devB="dev_22222222-2222-4222-8222-222222222222";
const context={encryptionKeyHex:"aa".repeat(32),environment:"test"};
const employee={workspaceId:ws,employeeId:"employee",workspaceRole:"USER"};
const cached={identityWorkspaceId:"identity_synthetic",applicationId:"CYINVOICE",employeeId:"manager",credentialVersion:1,employeeRevision:1,workspaceRole:"ADMIN",isIdentityAdmin:false,emailVerified:true};
const manager={workspaceId:ws,employeeId:"manager",workspaceRole:"ADMIN",authoritySnapshot:JSON.stringify(cached)};
const authority=(a=manager)=>({revalidate:async()=>a});
// What the production recovery/route passes: the saved approval IS the authority
// (no CYID call, no approving device/card re-check; seller must still match).
const approved=(id,operation="issue",snapshot=JSON.stringify(cached))=>approvedExecutionAuthority({},ws,snapshot,"manager",{applicationId:id,operation});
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
 requestedGross:50,unnumberedTemplateJson:template});
const approvalTarget=id=>({workspaceId:ws,applicationId:id,
 deviceId:devB,expectedRevision:2});
const reserveTarget=id=>({...approvalTarget(id),expectedRevision:3});
const sendTarget=(id,number)=>({...reserveTarget(id),
 ledgerId:number.ledgerId,allowanceNumber:number.allowanceNumber});
const invoiceRecord={invoice_number:invoice,status:99,cancel_date:0,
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
async function fixture(schema19=false,filename=":memory:",through21=true,through22=true){
 const sql=new DatabaseSync(filename);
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
 for(const f of migrations.filter(x=>x>="0014"&&x<"0019"))
  sql.exec(readFileSync("migrations/"+f,"utf8"));
 for(const file of migrations.filter(x=>x>="0019"&&(through21||x<"0021")&&(through22||x<"0022")))sql.exec(readFileSync("migrations/"+file,"utf8"));
 const appKey=await seal(context.encryptionKeyHex,ws,"amego",
   "SYNTHETIC_APP_KEY_DO_NOT_USE");
 sql.prepare(`INSERT INTO company_settings(
  workspace_id,seller_invoice,amego_app_key_ciphertext,revision,
  changed_by_employee_id,changed_by_device_id,changed_at)
  VALUES(?,'12345678',?,1,'manager',?,'2026-10-19T07:40:00.000Z')`)
  .run(ws,appKey,devB);
 // Canonical 0017/0018 are included in the preceding migration sequence.
 let beforeSend=null,loseReply=false,afterSend=null,beforeBatch=null,lostBatch=false;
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
  if(beforeBatch){const f=beforeBatch;beforeBatch=null;f();}
  sql.exec("BEGIN IMMEDIATE");
  let result;
  try{
   result=parts.map(p=>(runD1(p.q,p.args)));
   sql.exec("COMMIT");
  }catch(e){sql.exec("ROLLBACK");throw e;}
  if(lostBatch){lostBatch=false;throw new Error("lost batch reply AFTER commit");}
  return result;
 }};
 async function prepare(id){
  await create(db,input(id),context,authority(employee));
  const official=fakeOfficial();
  await approve(db,{...approvalTarget(id),expectedRevision:1},context,authority(through21?manager:{...manager,authoritySnapshot:undefined}),
   official.transport,clock);
  assert.equal(official.count,1);
  if(!through21||!through22){
   // Number reservation needs schema 23 columns; a schema 20 database gets the same reserved row directly.
   const app=sql.prepare("SELECT request_hash FROM allowance_applications WHERE application_id=?").get(id);
   const ledgerId="al_"+crypto.randomUUID(),number=format("20261019",1);
   sql.prepare(`INSERT INTO allowance_number_ledger(ledger_id,application_id,workspace_id,seller_invoice,environment,allowance_day,sequence,
    allowance_number,attempt,request_hash,status,created_by_device_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(ledgerId,id,ws,"12345678","test","20261019",1,number,1,app.request_hash,"reserved",devB,time.toISOString(),time.toISOString());
   return sendTarget(id,{ledgerId,allowanceNumber:number});
  }
  const num=await reserve(db,reserveTarget(id),context,authority(through21?manager:{...manager,authoritySnapshot:undefined}),clock);
  assert.equal(num.status,"reserved");
  return sendTarget(id,num);
 }
 return {sql,db,prepare,close:()=>sql.close(),
  beforeSend:f=>beforeSend=f,afterSend:f=>afterSend=f,
  lostReply:()=>loseReply=true,beforeBatch:f=>beforeBatch=f,lostBatch:()=>lostBatch=true};
}


const {createCloudAllowanceVoidApplication:createVoid}=await bundle("allowance-void-applications.ts");
const {previewCloudVoidForManager:previewVoid}=await bundle("allowance-void-manager-preview.ts");
const {approveCloudVoidAfterOfficialProof:approveVoid}=await bundle("allowance-void-manager-approval.ts");
const {executeCloudVoidOnce:executeVoid}=await bundle("allowance-void-one-shot-coordinator.ts");
const {allowanceNumberFromSequence:format}=await bundle("allowance-number-reservation.ts");
// Fake AMEGO. `plan` scripts the g0401 answers in order: a number is a code
// (0 creates the allowance, anything else creates nothing), "lost" throws after
// the allowance WAS created, "lostNotCreated" throws without creating it. After
// the plan every POST is accepted. allowance_status/allowance_query answer from
// what was actually posted; tests may flip `api.status` / `api.voided` / `api.hidden`.
function provider(options={}){
 const plan=[...(options.plan??[]),...Array(options.collisions??0).fill(4040161)];
 if(options.unknown)plan.unshift("lost");
 let posts=0,queries=0,statusCalls=0;const numbers=[],created=new Set();
 const api={status:options.pending?31:99,voided:false,hidden:false,
  get posts(){return posts;},get queries(){return queries;},get statusCalls(){return statusCalls;},numbers,created};
 api.transport=async(url,opts)=>{
  const data=JSON.parse(new URLSearchParams(opts.body).get("data"));
  if(url.endsWith("/invoice_query"))return Response.json({code:0,data:[options.invoiceRecord??invoiceRecord]});
  if(url.endsWith("/g0401")){
   const sentNumber=(Array.isArray(data)?data[0]:data).AllowanceNumber;
   posts++;numbers.push(sentNumber);
   const step=plan.length?plan.shift():0;
   if(step==="lost"){created.add(sentNumber);throw new Error("synthetic lost response");}
   if(step==="lostNotCreated")throw new Error("synthetic lost response");
   if(step===0)created.add(sentNumber);
   if(step===4040161||step===4040162)api.hidden=false; // the duplicate answer means AMEGO now has it
   return Response.json({code:step});
  }
  if(url.endsWith("/allowance_status")){
   statusCalls++;
   const number=data[0].AllowanceNumber;
   const row=!created.has(number)||api.hidden?{allowance_number:number,type:"NOT_FOUND",status:-1}:
    {allowance_number:number,type:api.voided?"D0501":"D0401",status:api.status,tax_amount:0,total_amount:50};
   return Response.json({code:0,msg:"",data:[row]});
  }
  if(url.endsWith("/allowance_query")){
   queries++;
   if(options.unavailable)return Response.json({code:71,data:null});
   const number=data.allowance_number;
   return Response.json({code:0,data:{allowance_number:number,allowance_date:20261019,
    invoice_type:"D0401",invoice_status:api.status,allowance_type:2,
    buyer_identifier:options.mismatch?"87654321":"0000000000",buyer_name:"FAKE BUYER",total_amount:50,tax_amount:0,cancel_date:0,wait:[],
    product_item:[{original_invoice_number:invoice,original_invoice_date:20261019,original_description:"FAKE ITEM",quantity:1,unit_price:50,amount:50,tax:0,tax_type:1}]}});
  }
  throw new Error("unexpected provider operation");
 };
 return api;
}
{
 const f=await fixture(true);const target=await f.prepare(app1);
 await changeCompanySettings(f.db,{workspaceId:ws,deviceId:devB,expectedRevision:1,
  sellerInvoice:"12345678",companyName:"Synthetic company",
  amegoAppKey:{action:"keep"},moExcelPassword:{action:"replace",value:"TEST_ROTATED_MO"}},
  authority({...manager,workspaceRole:"SUPER_ADMIN",isWorkspaceSuperAdmin:true,emailVerified:true}),context.encryptionKeyHex);
 const card=f.sql.prepare("SELECT revision,card_revision FROM company_settings").get();
 assert.equal(card.revision,1);assert.equal(card.card_revision,2);
 const api=provider();await execute(f.db,target,context,authority(),api.transport,clock);
 assert.equal(api.posts,1,"MO/name-only rotation preserves the original approval without a second manager action");
 assert.equal(f.sql.prepare("SELECT execution_state FROM allowance_applications WHERE application_id=?").get(app1).execution_state,"completed");
 f.close();
}
for(const [sequence,suffix] of [[1,"001"],[999,"999"],[1000,"A00"],[34695,"ZZZ"]])assert.equal(format("20261019",sequence),"A20261019"+suffix);
assert.throws(()=>format("20261019",34696));
// Exact official content closes automatically, including restart after timeout.
for(const mode of ["success","unknown","pending","mismatch"]){
 const f=await fixture(true);const t=await f.prepare(app1);const api=provider({unknown:mode==="unknown",pending:mode==="pending",mismatch:mode==="mismatch"});
 const result=await execute(f.db,t,context,authority(),api.transport,clock);
 assert.equal(result.executionState,mode==="pending"?"processing":mode==="mismatch"?"problem":"completed");
 if(mode==="mismatch")assert.equal(result.errorCode,"ALLOWANCE_NUMBER_CONTENT_MISMATCH");
 assert.equal(api.posts,1);
 // Restart: the follow-up reads AMEGO's status of the SAME number; it never POSTs while AMEGO shows it.
 const resumed=provider({pending:mode==="pending",mismatch:mode==="mismatch"});for(const n of api.created)resumed.created.add(n);
 await execute(f.db,t,context,authority(),resumed.transport,clock);
 assert.equal(resumed.posts,0,"already sent/confirmed never POSTs after restart");
 const ledgerStatus=f.sql.prepare("SELECT status FROM allowance_number_ledger WHERE application_id=? ORDER BY attempt DESC").get(app1).status;
 assert.equal(ledgerStatus,mode==="pending"||mode==="mismatch"?"sending":"confirmed","only an exact official match confirms; mismatch never advances the number");
 assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM allowance_number_ledger WHERE application_id=?").get(app1).n,1);
 f.close();
}
{
 const f=await fixture(true);const t=await f.prepare(app1);const api=provider({collisions:25});
 const result=await execute(f.db,t,context,authority(),api.transport,clock);
 assert.equal(result.executionState,"completed");assert.equal(api.posts,26,"no artificial 20-collision limit");
 assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM allowance_number_rejections").get().n,25);
 assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM allowance_reconciliation_checks WHERE evidence_kind='external_collision'").get().n,0,"no fabricated official collision snapshots");
 f.close();
}
{
 const f=await fixture(true);const t=await f.prepare(app1);const api=provider({unknown:true,unavailable:true});
 const result=await execute(f.db,t,context,authority(),api.transport,clock);assert.equal(result.executionState,"problem");
 assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM allowance_number_ledger").get().n,1);
 const next=provider({unavailable:true});await execute(f.db,t,context,authority(),next.transport,clock);assert.equal(next.posts,0);
 assert.ok(f.sql.prepare("SELECT first_error,last_error FROM allowance_applications WHERE application_id=?").get(app1).first_error);
 f.close();
}
{
 const f=await fixture(true);const t=await f.prepare(app1);const api=provider();
 const revoked=await execute(f.db,t,context,{revalidate:async()=>null},api.transport,clock);
 assert.equal(revoked.executionState,"problem");assert.equal(api.posts,0);f.close();
}
{
 const directory=mkdtempSync(join(tmpdir(),"allowance-auto-restart-"));const path=join(directory,"local.sqlite");
 try{
  const f=await fixture(true,path);const t=await f.prepare(app1);const api=provider({unknown:true,unavailable:true});
  await execute(f.db,t,context,authority(),api.transport,clock);f.close();
  const reopened=new DatabaseSync(path);
  const stmt=q=>({args:[],bind(...args){this.args=args;return this;},async first(){return reopened.prepare(q).get(...this.args)??null;},async all(){return{results:reopened.prepare(q).all(...this.args)};},async run(){return{meta:{changes:reopened.prepare(q).run(...this.args).changes}};}});
  const db={prepare:stmt,async batch(parts){reopened.exec("BEGIN");try{const rows=[];for(const part of parts)rows.push(await part.run());reopened.exec("COMMIT");return rows;}catch(e){reopened.exec("ROLLBACK");throw e;}}};
  const next=provider();for(const n of api.created)next.created.add(n);await execute(db,t,context,authority(),next.transport,clock);assert.equal(next.posts,0);
  assert.equal(reopened.prepare("SELECT execution_state FROM allowance_applications WHERE application_id=?").get(app1).execution_state,"completed");reopened.close();
 }finally{rmSync(directory,{recursive:true,force:true});}
}
const voidNumber="ALW-001",voidId="void_synthetic_01";
// Fake AMEGO for g0501. `plan` scripts the g0501 answers in order (a code,
// "lost" = reply lost without voiding); after the plan the post voids it (code 0).
// A code of 0 or 4050132 leaves the allowance voided. Tests flip `api.voided`,
// `api.notFound` and `api.status` to model what AMEGO shows afterwards.
function voidProvider(options={}){
 let posts=0;const plan=[...(options.plan??[])];
 if(options.unknown)plan.unshift("lost");
 if(options.waiting)plan.unshift(4050141);
 const api={voided:!!options.alreadyVoided,notFound:false,status:99,get posts(){return posts;}};
 api.transport=async(url,opts)=>{
  if(url.endsWith("/allowance_status"))return Response.json({code:0,msg:"",data:[api.notFound?
   {allowance_number:voidNumber,type:"NOT_FOUND",status:-1}:
   {allowance_number:voidNumber,type:api.voided?"D0501":"D0401",status:api.status,tax_amount:0,total_amount:50}]});
  if(url.endsWith("/allowance_query"))return Response.json({code:0,data:{allowance_number:voidNumber,invoice_type:api.voided?"D0501":"D0401",invoice_status:99,
   allowance_type:2,cancel_date:api.voided?20261019:0,buyer_identifier:"0000000000",buyer_name:"FAKE BUYER",wait:[],
   total_amount:50,tax_amount:0,product_item:[{original_invoice_number:invoice,original_invoice_date:20261019,original_description:"FAKE ITEM",quantity:1,unit_price:50,amount:50,tax:0,tax_type:1}]}});
  if(url.endsWith("/g0501")){
   posts++;const step=plan.length?plan.shift():0;
   if(step==="lost")throw new Error("lost reply");
   if((step===0&&!options.keepOpen)||step===4050132)api.voided=true;
   return Response.json({code:step});
  }
  throw new Error("unexpected void request");
 };return api;
}
async function preparedVoid(f,api){
 const t={workspaceId:ws,applicationId:voidId,deviceId:devB,expectedRevision:2};
 await createVoid(f.db,{...t,deviceId:devA,environment:"test",allowanceNumber:voidNumber,originalInvoiceNumber:invoice,reason:"SYNTHETIC RETURN"},context,authority(employee));
 const proof=await previewVoid(f.db,t,context,authority(),api.transport,clock);
 await approveVoid(f.db,{...t,expectedRevision:1,requestHash:proof.requestHash,expectedOfficialSnapshotHash:proof.officialSnapshotHash},context,authority(),api.transport,clock);
 return t;
}
const resumeEnv=(f,schema="24")=>({DB:f.db,APP_ENV:"production",SCHEMA_VERSION:schema,API_VERSION:"1",COMPANY_SETTINGS_KEY_HEX:context.encryptionKeyHex,
 ALLOWANCE_API_ENABLED:"true",ALLOWANCE_G0401_SEND_ENABLED:"true",ALLOWANCE_G0501_SEND_ENABLED:"true"});
const voidRow=f=>f.sql.prepare("SELECT status,execution_state,returned_at,last_error FROM allowance_void_requests WHERE application_id=?").get(voidId);
for(const mode of ["normal","already","unknown","pending"]){
 const f=await fixture(true),api=voidProvider({alreadyVoided:mode==="already",unknown:mode==="unknown",keepOpen:mode==="pending",waiting:mode==="pending"});
 const t=await preparedVoid(f,api);const result=await executeVoid(f.db,t,context,authority(),api.transport,clock,true);
 // A lost reply is read back from AMEGO's status; while it still shows the allowance open it stays processing.
 assert.equal(result.executionState,mode==="pending"||mode==="unknown"?"processing":"completed");
 assert.equal(api.posts,mode==="already"?0:1);
 f.close();
}
{
 // Same-number g0501 is idempotent: no attempt cap, but never twice within 60 s.
 const f=await fixture(true),api=voidProvider({unknown:true,keepOpen:true,plan:Array(8).fill("lost")});const t=await preparedVoid(f,api);
 let offset=0;const later=()=>new Date(time.valueOf()+offset);
 for(let n=1;n<=5;n++){
  const result=await executeVoid(f.db,t,context,authority(),api.transport,later,true);
  assert.equal(api.posts,n,"attempts beyond the old 3-attempt cap are allowed");assert.equal(result.executionState,"processing");
  offset+=30_000;await executeVoid(f.db,t,context,authority(),api.transport,later,true);
  assert.equal(api.posts,n,"no second same-number post within 60 seconds");
  offset+=31_000;
 }
 assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM allowance_void_send_attempts").get().n,5);
 assert.equal(voidRow(f).returned_at,null);assert.notEqual(voidRow(f).last_error,"VOID_RETRY_LIMIT_REACHED");f.close();
}
{
 const f=await fixture(true),api=voidProvider({keepOpen:true,waiting:true});const t=await preparedVoid(f,api);
 await executeVoid(f.db,t,context,authority(),api.transport,clock,true);
 await executeVoid(f.db,t,context,authority(),api.transport,()=>new Date(time.valueOf()+120_000),true);
 assert.equal(api.posts,2,"4050141 waiting: same number is re-posted only after 60 s and AMEGO never gets a different request");
 f.close();
}
// g0501 answers: 4050132 already voided / 4050131 in progress / configuration / definite refusal.
for(const [code,expected] of [[4050132,"completed"],[4050131,"processing"],[10,"processing"],[16,"problem"],[4050135,"returned"],[4050134,"returned"],[4050133,"returned"]]){
 const f=await fixture(true),api=voidProvider({plan:[code],keepOpen:true});const t=await preparedVoid(f,api);
 const result=await executeVoid(f.db,t,context,authority(),api.transport,clock,true);
 const row=voidRow(f);
 if(expected==="returned"){
  assert.equal(result.returned,true,"code "+code);assert.equal(result.executionState,"completed");
  assert.ok(row.returned_at,"void row returned/closed");assert.equal(row.status,"approved");assert.equal(row.execution_state,"completed");
  assert.equal(row.last_error,"AMEGO_"+code);
  await resumeApprovedCloudAllowances(resumeEnv(f),ws,api.transport,()=>new Date(time.valueOf()+600_000));assert.equal(api.posts,1,"returned request is skipped by recovery and never posts again");
 }else{
  assert.equal(result.executionState,expected,"code "+code);assert.equal(row.returned_at,null);
  assert.equal(row.execution_state,expected);
 }
 if(code===16){
  const retry=await executeVoid(f.db,t,context,authority(),api.transport,()=>new Date(time.valueOf()+61_000),true);
  assert.equal(api.posts,2,"configuration problem: next run posts the same number again");assert.equal(retry.executionState,"processing");
 }
 f.close();
}
{
 // AMEGO has no such allowance: nothing to void, the request is returned and closed (no POST).
 const f=await fixture(true),api=voidProvider({});const t=await preparedVoid(f,api);
 api.notFound=true;
 const result=await executeVoid(f.db,t,context,authority(),api.transport,clock,true);
 assert.equal(result.returned,true);assert.equal(api.posts,0);
 assert.ok(voidRow(f).returned_at);assert.equal(voidRow(f).execution_state,"completed");f.close();
}
{
 // Upload to the MOF platform failed (91) is a problem; later 99 + voided completes.
 const f=await fixture(true),api=voidProvider({keepOpen:true});const t=await preparedVoid(f,api);
 api.status=91;
 const result=await executeVoid(f.db,t,context,authority(),api.transport,clock,true);
 assert.equal(result.executionState,"problem");assert.equal(result.errorCode,"AMEGO_UPLOAD_FAILED");assert.equal(api.posts,0);
 api.status=99;api.voided=true;
 assert.equal((await executeVoid(f.db,t,context,authority(),api.transport,clock,true)).executionState,"completed");
 f.close();
}
{
 // The approving manager/device/card are not re-checked for an approved void.
 const f=await fixture(true),api=voidProvider({});const t=await preparedVoid(f,api);
 f.sql.prepare("UPDATE devices SET status='revoked' WHERE device_id=?").run(devB);
 const result=await executeVoid(f.db,t,context,approved(voidId,"void"),api.transport,clock,true);
 assert.equal(result.executionState,"completed");assert.equal(api.posts,1);f.close();
}
// One ordinary approval/execution has a bounded live-authority IO budget.
{
 const f=await fixture();await create(f.db,input(app1),context,authority(employee));
 let checks=0;const counted={revalidate:async()=>{checks++;return manager;}};
 const grant=await approve(f.db,{...approvalTarget(app1),expectedRevision:1},context,counted,fakeOfficial().transport,clock);
 assert.ok(checks<=5);const api=provider();
 const result=await execute(f.db,{...reserveTarget(app1),expectedRevision:grant.approvedRevision},context,counted,api.transport,clock);
 assert.equal(result.executionState,"completed");assert.equal(api.posts,1);
 assert.ok(checks<=16,"same immutable request is not repeatedly loaded/revalidated between internal stages");f.close();
}
// Recovery uses the saved approval as the authority: it never asks CYID again.
{
 const env={CYID_ENABLED:"true",IDENTITY:{fetch(){}},IDENTITY_APPLICATION_ID:"CYINVOICE",IDENTITY_WORKSPACE_ID:"identity_synthetic",IDENTITY_CYINVOICE_WORKSPACE_ID:ws,
  IDENTITY_AUTHORITY:{async invalidateCache(){return{workspaceId:"identity_synthetic",applicationId:"CYINVOICE",available:true,invalidated:[]};}}};
 const auth=approvedExecutionAuthority(env,ws,JSON.stringify(cached),"manager",{applicationId:app1,operation:"issue"});assert.equal((await auth.revalidate()).employeeId,"manager");
 const f=await fixture();
 await assert.rejects(()=>create(f.db,input(app2),context,auth),/LIVE_SESSION_REQUIRED/);
 await assert.rejects(()=>approve(f.db,approvalTarget(app1),context,auth),/LIVE_SESSION_REQUIRED/);
 await assert.rejects(()=>execute(f.db,reserveTarget(app2),context,auth),()=>true);
 f.close();
 // The manager's CYID state changing later (revoked/password/profile) no longer matters.
 let cyidCalls=0;
 env.IDENTITY_AUTHORITY.invalidateCache=async()=>{cyidCalls++;return{workspaceId:"identity_synthetic",applicationId:"CYINVOICE",available:true,invalidated:["manager"]};};
 assert.equal((await auth.revalidate()).employeeId,"manager");
 assert.equal((await approvedExecutionAuthority(env,ws,null,"manager",{applicationId:app1,operation:"issue"}).revalidate()).employeeId,"manager","old approval without a stored snapshot still executes");
 assert.equal((await approvedExecutionAuthority(env,ws,JSON.stringify({...cached,workspaceRole:"SUPER_ADMIN"}),"manager",{applicationId:app1,operation:"void"}).revalidate()).workspaceRole,"SUPER_ADMIN");
 assert.equal(cyidCalls,0,"execution never calls CYID");
}
// The existing runtime sync actually drives recovery without another manager
// password, continuation button, service queue, or scheduled Worker.
{
 const f=await fixture(true);await f.prepare(app1);const api=provider();
 const env={DB:f.db,APP_ENV:"production",SCHEMA_VERSION:"24",API_VERSION:"1",COMPANY_SETTINGS_KEY_HEX:context.encryptionKeyHex,
  ALLOWANCE_API_ENABLED:"true",ALLOWANCE_G0401_SEND_ENABLED:"true",ALLOWANCE_G0501_SEND_ENABLED:"false",
  CYID_ENABLED:"true",IDENTITY:{async fetch(){return Response.json({identity:"ready"});}},
  IDENTITY_APPLICATION_ID:"CYINVOICE",IDENTITY_WORKSPACE_ID:"identity_synthetic",IDENTITY_CYINVOICE_WORKSPACE_ID:ws,
  IDENTITY_AUTHORITY:{async invalidateCache(){return{workspaceId:"identity_synthetic",applicationId:"CYINVOICE",available:true,invalidated:[]};}}};
 const token="cydev_"+"a".repeat(64),digest=createHash("sha256").update(token).digest("hex");
 f.sql.prepare("UPDATE devices SET token_hash=? WHERE device_id=?").run(digest,devA);
 const {handleRuntimeSync}=await bundle("runtime-sync.ts");
 const originalFetch=globalThis.fetch;globalThis.fetch=api.transport;let background;
 try{
  const request=()=>new Request("https://fake.invalid/v1/runtime/sync",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({synchronize:true,authorities:[],allowanceIds:[app1]})});
  await handleRuntimeSync(request(),env,{waitUntil(p){background=p;}});await background;
  assert.equal(api.posts,1);
  const reply=await handleRuntimeSync(request(),env,{waitUntil(p){background=p;}});await background;
  assert.equal((await reply.json()).allowances[0].execution_state,"completed");assert.equal(api.posts,1);
  // Page another device's history without hiding completed known operations.
  for(let n=0;n<60;n++)await create(f.db,input("runtime_page_"+String(n).padStart(3,"0")),context,authority(employee),clock);
  let issueCursor="",voidCursor="";const seen=new Set();
  for(let page=0;page<4;page++){
   const req=new Request("https://fake.invalid/v1/runtime/sync",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({synchronize:true,authorities:[],allowanceIds:[app1],allowanceIssueCursor:issueCursor,allowanceVoidCursor:voidCursor})});
   const response=await handleRuntimeSync(req,env,{waitUntil(p){background=p;}});await background;
   const data=await response.json();assert.equal(response.status,200);assert.ok(data.allowances.length<=150);
   for(const row of data.allowances)seen.add(row.application_id);
   issueCursor=data.allowanceCursors.issue;voidCursor=data.allowanceCursors.void;
   if(!issueCursor)break;
  }
  assert.equal(seen.size,61);assert.equal(api.posts,1);
 }finally{globalThis.fetch=originalFetch;f.close();}
}
{
 const f=await fixture(true);const t=await f.prepare(app1);const api=provider();
 f.lostReply();const held=await execute(f.db,t,context,authority(),api.transport,clock);
 assert.equal(held.executionState,"problem");assert.equal(api.posts,0,"lost CAS acknowledgement cannot POST");
 // Restart: AMEGO shows no such number and no POST was ever prepared, so the SAME number is posted (never a new one).
 const resumed=await execute(f.db,t,context,authority(),api.transport,clock);
 assert.equal(api.posts,1);assert.deepEqual(api.numbers,[t.allowanceNumber],"restart posts only the original number");assert.equal(resumed.executionState,"completed");
 assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM allowance_number_ledger").get().n,1);f.close();
}
{
 const f=await fixture(true);const t=await f.prepare(app1);const api=provider();
 f.afterSend(()=>f.sql.prepare("UPDATE devices SET status='revoked' WHERE device_id=?").run(devB));
 const result=await execute(f.db,t,context,approved(app1),api.transport,clock);
 assert.equal(api.posts,1,"approving device revoked after the approval does not suppress the saved approval");assert.equal(result.executionState,"completed");f.close();
}
{
 const f=await fixture(true),api=voidProvider({keepOpen:true});const t=await preparedVoid(f,api);
 f.sql.prepare(`INSERT INTO allowance_void_send_claims(application_id,workspace_id,environment,seller_invoice,allowance_fingerprint,request_hash,official_snapshot_hash,manager_actor_id,manager_device_id,claimed_at)
  SELECT r.application_id,r.workspace_id,r.environment,r.seller_invoice,r.allowance_fingerprint,r.request_hash,a.official_snapshot_hash,a.manager_actor_id,a.manager_device_id,a.approved_at
  FROM allowance_void_requests r JOIN allowance_void_approvals a ON a.application_id=r.application_id WHERE r.application_id=?`).run(voidId);
 const legacy=await executeVoid(f.db,t,context,authority(),api.transport,clock,true);
 // Same-number g0501 is idempotent (4050132), so a claim without attempt evidence no longer blocks: it posts the same number.
 assert.equal(legacy.executionState,"processing");assert.equal(api.posts,1);
 const official=voidProvider({alreadyVoided:true});
 assert.equal((await executeVoid(f.db,t,context,authority(),official.transport,clock,true)).executionState,"completed");assert.equal(official.posts,0);f.close();
}
{
 const directory=mkdtempSync(join(tmpdir(),"schema20-forward21-")),path=join(directory,"schema20.sqlite"),backup=join(directory,"backup.sqlite");
 try{
  const f=await fixture(true,path,false);const t=await f.prepare(app1);
  f.sql.prepare("UPDATE allowance_number_ledger SET status='sending' WHERE application_id=?").run(app1);
  const before=f.sql.prepare("SELECT * FROM allowance_number_ledger").all();copyFileSync(path,backup);
  const migration=readFileSync("migrations/0021_allowance_automatic_execution.sql","utf8");
  assert.throws(()=>{f.sql.exec("BEGIN");try{f.sql.exec(migration+";SELECT * FROM nonexistent_injected_failure;");f.sql.exec("COMMIT");}catch(e){f.sql.exec("ROLLBACK");throw e;}},/no such table/);
  assert.ok(!f.sql.prepare("PRAGMA table_info(allowance_applications)").all().some(r=>r.name==="execution_state"));
  f.sql.exec(migration);assert.deepEqual(f.sql.prepare("SELECT * FROM allowance_number_ledger").all(),before);
  assert.deepEqual(f.sql.prepare("PRAGMA foreign_key_check").all(),[]);
  assert.equal(f.sql.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
  assert.equal(f.sql.prepare("SELECT authority_snapshot FROM allowance_execution_approvals").get().authority_snapshot,null,"old approval authority is never fabricated");
  assert.equal(f.sql.prepare("SELECT status FROM allowance_number_ledger").get().status,"sending");
  f.close();const restored=new DatabaseSync(backup,{readOnly:true});
  assert.deepEqual(restored.prepare("SELECT * FROM allowance_number_ledger").all(),before);
  assert.ok(!restored.prepare("PRAGMA table_info(allowance_applications)").all().some(r=>r.name==="execution_state"));restored.close();
 }finally{rmSync(directory,{recursive:true,force:true});}
}
{
 const f=await fixture(true,":memory:",true,false);const target=await f.prepare(app1);
 const tables=["allowance_applications","allowance_execution_approvals","allowance_number_ledger","allowance_application_audit_events"];
 const snapshot=()=>tables.map(name=>f.sql.prepare("SELECT * FROM "+name).all());
 const before=snapshot(),oldTrigger=f.sql.prepare("SELECT sql FROM sqlite_master WHERE name='allowance_application_transition_guard'").get().sql;
 const migration=readFileSync("migrations/0022_allowance_unsent_withdrawal.sql","utf8");
 assert.throws(()=>{f.sql.exec("BEGIN");try{f.sql.exec(migration+";SELECT * FROM injected_missing;");f.sql.exec("COMMIT");}catch(e){f.sql.exec("ROLLBACK");throw e;}},/no such table/);
 assert.equal(f.sql.prepare("SELECT sql FROM sqlite_master WHERE name='allowance_application_transition_guard'").get().sql,oldTrigger);
 assert.deepEqual(snapshot(),before);
 assert.equal(f.sql.prepare("PRAGMA table_info(company_settings)").all().some(c=>c.name==="company_name"),false,"failed migration rolls back card DDL");
 f.sql.exec(migration);assert.deepEqual(snapshot(),before);
 const card=f.sql.prepare("SELECT * FROM company_settings").get();
 assert.equal(card.company_name,"");assert.equal(card.card_revision,card.revision,
  "non-empty schema21 company data starts with its exact original version");
 // The new executor needs the schema 23/24 columns: carry the migrated database forward first.
 for(const later of ["0023_allowance_return_decision.sql","0024_allowance_approved_outcomes.sql"])f.sql.exec(readFileSync("migrations/"+later,"utf8"));
 assert.deepEqual(f.sql.prepare("PRAGMA foreign_key_check").all(),[]);
 // Withdrawal winning the race prevents a stale executor from posting.
 f.beforeSend(()=>f.sql.prepare("UPDATE allowance_applications SET status='withdrawn',manager_actor_id=NULL,actor_id='other_current_manager',revision=4,returned_at='2026-10-19T08:00:00.000Z',return_ciphertext='synthetic-return' WHERE application_id=?").run(app1));
 const api=provider();await execute(f.db,target,context,authority(),api.transport,clock);
 assert.equal(api.posts,0);
 assert.equal(f.sql.prepare("SELECT status FROM allowance_applications WHERE application_id=?").get(app1).status,"withdrawn");
 assert.deepEqual(f.sql.prepare("PRAGMA foreign_key_check").all(),[]);
 assert.equal(f.sql.prepare("PRAGMA integrity_check").get().integrity_check,"ok");f.close();
}
// ---------------------------------------------------------------------------
// Approved request = the authority. AMEGO's answers decide the rest.
const at=ms=>()=>new Date(time.valueOf()+ms);
const issueRow=(f,id=app1)=>f.sql.prepare("SELECT status,revision,actor_id,manager_actor_id,returned_at,return_ciphertext,execution_state,first_error,last_error FROM allowance_applications WHERE application_id=?").get(id);
const ledgerRows=(f,id=app1)=>f.sql.prepare("SELECT ledger_id,allowance_number,status,attempt FROM allowance_number_ledger WHERE application_id=? ORDER BY attempt").all(id);
const outcomes=f=>f.sql.prepare("SELECT application_id,outcome,provider_code FROM allowance_provider_outcomes").all();
function assertReturned(f,code,id=app1){
 const row=issueRow(f,id);
 assert.equal(row.status,"withdrawn");assert.ok(row.returned_at);assert.ok(row.return_ciphertext);
 assert.equal(row.execution_state,"completed");assert.equal(row.actor_id,"system");assert.equal(row.manager_actor_id,null);
 if(code)assert.equal(row.last_error,code);
}
// Approval authority is not re-checked: card revision, approving device and CYID state do not matter.
{
 const f=await fixture(true);const t=await f.prepare(app1);
 await changeCompanySettings(f.db,{workspaceId:ws,deviceId:devB,expectedRevision:1,sellerInvoice:"12345678",companyName:"Synthetic company",
  amegoAppKey:{action:"replace",value:"SYNTHETIC_APP_KEY_DO_NOT_USE"},moExcelPassword:{action:"keep"}},
  authority({...manager,workspaceRole:"SUPER_ADMIN",isWorkspaceSuperAdmin:true,emailVerified:true}),context.encryptionKeyHex);
 assert.equal(f.sql.prepare("SELECT revision FROM company_settings").get().revision,2,"re-entering the same AMEGO app key bumps the card revision");
 f.sql.prepare("UPDATE devices SET status='revoked' WHERE device_id=?").run(devB);
 let cyid=0;const env={IDENTITY_AUTHORITY:{async invalidateCache(){cyid++;return{invalidated:["manager"]};}}};
 const api=provider();
 const result=await execute(f.db,t,context,approvedExecutionAuthority(env,ws,JSON.stringify(cached),"manager",{applicationId:app1,operation:"issue"}),api.transport,clock);
 assert.equal(result.executionState,"completed");assert.equal(api.posts,1);assert.equal(cyid,0);
 assert.equal(ledgerRows(f)[0].status,"confirmed");f.close();
}
{
 // Only the seller invoice number must still match.
 const f=await fixture(true);const t=await f.prepare(app1);
 f.sql.prepare("UPDATE company_settings SET seller_invoice='87654321'").run();
 const api=provider();const result=await execute(f.db,t,context,approved(app1),api.transport,clock);
 assert.equal(result.executionState,"problem");assert.match(result.errorCode,/FROZEN_UNAVAILABLE|COMPANY_CHANGED/);assert.equal(api.posts,0);
 assert.equal(issueRow(f).returned_at,null,"a seller change is a problem, not a return");f.close();
}
// Send-time proof: only the business fact (remaining / cancelled) matters, not the raw hash.
{
 const f=await fixture(true);const t=await f.prepare(app1);
 const api=provider({invoiceRecord:{...invoiceRecord,product_item:[{description:"FAKE ORIGINAL CHANGED AT AMEGO"}],wait:[],allowance:[]}});
 const result=await execute(f.db,t,context,approved(app1),api.transport,clock);
 assert.equal(result.executionState,"completed");assert.equal(api.posts,1,"unrelated raw AMEGO changes do not block");f.close();
}
for(const [name,record,code] of [
 ["remaining insufficient",{...invoiceRecord,total_amount:40},"ALLOWANCE_OFFICIAL_PROOF_EXCEEDS_OFFICIAL_REMAINING"],
 ["invoice cancelled",{...invoiceRecord,cancel_date:20261019},"ALLOWANCE_OFFICIAL_PROOF_INVOICE_CANCELLED"]]){
 const f=await fixture(true);const t=await f.prepare(app1);
 const api=provider({invoiceRecord:record});
 const result=await execute(f.db,t,context,approved(app1),api.transport,clock);
 assert.equal(result.returned,true,name);assert.equal(result.executionState,"completed");assert.equal(api.posts,0,name+": no POST");
 assertReturned(f,code);assert.equal(ledgerRows(f)[0].status,"reserved","no number was ever sent");
 const again=provider();
 await resumeApprovedCloudAllowances(resumeEnv(f),ws,again.transport,at(600_000));
 assert.equal(again.posts,0,"recovery skips a returned request");assert.equal(issueRow(f).status,"withdrawn");f.close();
}
// Definite AMEGO refusal: returned/closed, outcome recorded, the in-flight fence is released.
for(const code of [4040171,4040126]){
 const f=await fixture(true);const t=await f.prepare(app1),t2=await f.prepare(app2);
 const api=provider({plan:[code]});
 const result=await execute(f.db,t,context,approved(app1),api.transport,clock);
 assert.equal(result.returned,true,"code "+code);assert.equal(api.posts,1);
 assertReturned(f,"AMEGO_"+code);
 assert.deepEqual(outcomes(f).map(o=>[o.application_id,o.outcome,o.provider_code]),[[app1,"rejected",code]]);
 assert.equal(ledgerRows(f)[0].status,"sending","the refused number is not reused or advanced");
 const other=provider();
 const next=await execute(f.db,t2,context,approved(app2),other.transport,clock);
 assert.equal(next.executionState,"completed","fence released: another application on the same original invoice may now send");assert.equal(other.posts,1);
 assert.equal(issueRow(f,app2).returned_at,null);f.close();
}
{
 // While an earlier number is still in flight for the same original invoice, the other application cannot send.
 const f=await fixture(true);const t=await f.prepare(app1),t2=await f.prepare(app2);
 const api=provider({plan:["lostNotCreated"]});
 assert.equal((await execute(f.db,t,context,approved(app1),api.transport,clock)).executionState,"processing");
 const blocked=provider();const result=await execute(f.db,t2,context,approved(app2),blocked.transport,clock);
 assert.equal(blocked.posts,0);assert.notEqual(result.executionState,"completed");f.close();
}
// Retry / configuration answers: nothing was created, the SAME number is posted again.
for(const [code,state] of [[10,"processing"],[18,"processing"],[21,"processing"],[4040152,"processing"],[4040158,"processing"],
 [11,"problem"],[12,"problem"],[13,"problem"],[14,"problem"],[15,"problem"],[16,"problem"],[19,"problem"],[22,"problem"]]){
 const f=await fixture(true);const t=await f.prepare(app1);const api=provider({plan:[code]});
 const first=await execute(f.db,t,context,approved(app1),api.transport,clock);
 assert.equal(first.executionState,state,"code "+code);assert.equal(first.errorCode,"AMEGO_"+code);
 assert.equal(issueRow(f).execution_state,state);assert.equal(ledgerRows(f).length,1);assert.equal(ledgerRows(f)[0].status,"sending","ledger stays sending");
 assert.equal(issueRow(f).returned_at,null);assert.deepEqual(outcomes(f),[]);
 const second=await execute(f.db,t,context,approved(app1),api.transport,clock);
 assert.equal(second.executionState,"completed","code "+code);assert.equal(api.posts,2);
 assert.deepEqual(api.numbers,[t.allowanceNumber,t.allowanceNumber],"same number re-posted, no new ledger attempt");
 assert.equal(ledgerRows(f).length,1);assert.equal(ledgerRows(f)[0].status,"confirmed");
 assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM allowance_number_rejections").get().n,0);f.close();
}
// Unknown result (reply lost): read AMEGO first; re-POST the same number only after 120 s of silence.
{
 const f=await fixture(true);const t=await f.prepare(app1);const api=provider({plan:["lostNotCreated"]});
 assert.equal((await execute(f.db,t,context,approved(app1),api.transport,clock)).executionState,"processing");assert.equal(api.posts,1);
 await execute(f.db,t,context,approved(app1),api.transport,at(60_000));assert.equal(api.posts,1,"no re-POST before 120 seconds");
 await execute(f.db,t,context,approved(app1),api.transport,at(119_000));assert.equal(api.posts,1,"still none just before 120 seconds");
 assert.equal(issueRow(f).execution_state,"processing");
 const done=await execute(f.db,t,context,approved(app1),api.transport,at(120_000));
 assert.equal(api.posts,2,"re-POST at 120 seconds");assert.deepEqual(api.numbers,[t.allowanceNumber,t.allowanceNumber]);
 assert.equal(done.executionState,"completed");assert.equal(ledgerRows(f).length,1);assert.equal(ledgerRows(f)[0].status,"confirmed");f.close();
}
{
 // The lost POST DID create the allowance but AMEGO does not show it yet; the re-POST answers 4040161
 // (our own number): read it back, full match, confirmed with the SAME number (no advance).
 const f=await fixture(true);const t=await f.prepare(app1);const api=provider({plan:["lost",4040161]});api.hidden=true;
 assert.equal((await execute(f.db,t,context,approved(app1),api.transport,clock)).executionState,"processing");
 const done=await execute(f.db,t,context,approved(app1),api.transport,at(130_000));
 assert.equal(api.posts,2);assert.equal(done.executionState,"completed");assert.equal(done.allowanceNumber,t.allowanceNumber);
 assert.deepEqual(api.numbers,[t.allowanceNumber,t.allowanceNumber]);
 assert.equal(ledgerRows(f).length,1,"no new number after a duplicate answer to our own earlier POST");assert.equal(ledgerRows(f)[0].status,"confirmed");
 assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM allowance_number_rejections").get().n,0);f.close();
}
// AMEGO status 91 (upload failed) is a problem; later 99 + exact match completes with the same number.
{
 const f=await fixture(true);const t=await f.prepare(app1);const api=provider();api.status=91;
 const bad=await execute(f.db,t,context,approved(app1),api.transport,clock);
 assert.equal(bad.executionState,"problem");assert.equal(bad.errorCode,"AMEGO_UPLOAD_FAILED");assert.equal(ledgerRows(f)[0].status,"sending");
 api.status=99;
 const good=await execute(f.db,t,context,approved(app1),api.transport,at(30_000));
 assert.equal(good.executionState,"completed");assert.equal(api.posts,1,"never re-posted");assert.equal(ledgerRows(f)[0].status,"confirmed");f.close();
}
for(const status of [1,2,3,31,32]){
 const f=await fixture(true);const t=await f.prepare(app1);const api=provider();api.status=status;
 const result=await execute(f.db,t,context,approved(app1),api.transport,clock);
 assert.equal(result.executionState,"processing","status "+status);assert.equal(api.queries,0,"no readback before AMEGO shows 99");f.close();
}
// AMEGO voided the number itself (D0501/99): outcome recorded, request returned and closed.
{
 const f=await fixture(true);const t=await f.prepare(app1);const api=provider();api.voided=true;
 const result=await execute(f.db,t,context,approved(app1),api.transport,clock);
 assert.equal(result.returned,true);assert.equal(api.posts,1);assertReturned(f,"ALLOWANCE_VOIDED_AT_PROVIDER");
 assert.deepEqual(outcomes(f).map(o=>[o.outcome,o.provider_code]),[["voided_at_provider",null]]);
 await resumeApprovedCloudAllowances(resumeEnv(f),ws,api.transport,at(600_000));assert.equal(api.posts,1);f.close();
}
// Scheduling: next_check_at = now+60 s after a processing result, now+300 s after a problem result;
// resume skips rows whose next_check_at is still in the future.
const nextCheck=(f,table,id)=>f.sql.prepare(`SELECT next_check_at FROM ${table} WHERE application_id=?`).get(id).next_check_at;
for(const [plan,state,delay] of [[10,"processing",60_000],[11,"problem",300_000]]){
 const f=await fixture(true);const t=await f.prepare(app1);const api=provider({plan:[plan]});
 const first=await execute(f.db,t,context,approved(app1),api.transport,clock);
 assert.equal(first.executionState,state);
 assert.equal(nextCheck(f,"allowance_applications",app1),new Date(time.valueOf()+delay).toISOString(),"issue next_check_at after "+state);
 await resumeApprovedCloudAllowances(resumeEnv(f),ws,api.transport,at(delay-1_000));
 assert.equal(api.posts,1,"resume skips an issue whose next_check_at is in the future ("+state+")");
 await resumeApprovedCloudAllowances(resumeEnv(f),ws,api.transport,at(delay));
 assert.equal(api.posts,2,"resume picks the issue up once next_check_at is reached ("+state+")");f.close();
}
for(const [code,state,delay] of [[10,"processing",60_000],[16,"problem",300_000]]){
 const f=await fixture(true),api=voidProvider({plan:[code],keepOpen:true});const t=await preparedVoid(f,api);
 const first=await executeVoid(f.db,t,context,authority(),api.transport,clock,true);
 assert.equal(first.executionState,state);
 assert.equal(nextCheck(f,"allowance_void_requests",voidId),new Date(time.valueOf()+delay).toISOString(),"void next_check_at after "+state);
 await resumeApprovedCloudAllowances(resumeEnv(f),ws,api.transport,at(delay-1_000));
 assert.equal(api.posts,1,"resume skips a void whose next_check_at is in the future ("+state+")");
 await resumeApprovedCloudAllowances(resumeEnv(f),ws,api.transport,at(delay));
 assert.equal(api.posts,2,"resume picks the void up once next_check_at is reached ("+state+")");f.close();
}
{
 // One resume round executes at most 10 issue + 10 void rows; the rest wait for the next round.
 const f=await fixture(true);
 const issueIds=Array.from({length:12},(_,i)=>"application_resume_"+String(i).padStart(2,"0"));
 const voidIds=Array.from({length:12},(_,i)=>"void_resume_"+String(i).padStart(2,"0"));
 const issueApi=provider();const voided=new Set();let g0501=0;
 const voidApi={transport:async(url,opts)=>{
  const data=JSON.parse(new URLSearchParams(opts.body).get("data"));
  const entry=(number)=>({allowance_number:number,type:voided.has(number)?"D0501":"D0401",status:99,tax_amount:0,total_amount:50});
  if(url.endsWith("/allowance_status"))return Response.json({code:0,msg:"",data:[entry(data[0].AllowanceNumber)]});
  if(url.endsWith("/allowance_query"))return Response.json({code:0,data:{...entry(data.allowance_number),invoice_status:99,invoice_type:voided.has(data.allowance_number)?"D0501":"D0401",
   allowance_type:2,cancel_date:voided.has(data.allowance_number)?20261019:0,buyer_identifier:"0000000000",buyer_name:"FAKE BUYER",wait:[],
   product_item:[{original_invoice_number:invoice,original_invoice_date:20261019,original_description:"FAKE ITEM",quantity:1,unit_price:50,amount:50,tax:0,tax_type:1}]}});
  if(url.endsWith("/g0501")){g0501++;voided.add(data[0].CancelAllowanceNumber);return Response.json({code:0});}
  throw new Error("unexpected void request "+url);
 }};
 const mixed=async(url,opts)=>{
  const data=JSON.parse(new URLSearchParams(opts.body).get("data"));
  const number=url.endsWith("/allowance_status")?data[0].AllowanceNumber:url.endsWith("/allowance_query")?data.allowance_number:null;
  return (url.endsWith("/g0501")||number?.startsWith("ALW-")?voidApi:issueApi).transport(url,opts);
 };
 for(const id of issueIds)await f.prepare(id);
 for(const [i,id] of voidIds.entries()){
  const target={workspaceId:ws,applicationId:id,deviceId:devB,expectedRevision:2};
  await createVoid(f.db,{...target,deviceId:devA,environment:"test",allowanceNumber:"ALW-"+String(i+1).padStart(3,"0"),originalInvoiceNumber:invoice,reason:"SYNTHETIC RETURN"},context,authority(employee));
  const proof=await previewVoid(f.db,target,context,authority(),mixed,clock);
  await approveVoid(f.db,{...target,expectedRevision:1,requestHash:proof.requestHash,expectedOfficialSnapshotHash:proof.officialSnapshotHash},context,authority(),mixed,clock);
 }
 await resumeApprovedCloudAllowances(resumeEnv(f),ws,mixed,at(600_000));
 assert.equal(issueApi.posts,10,"one round sends at most 10 issue rows");assert.equal(g0501,10,"one round sends at most 10 void rows");
 await resumeApprovedCloudAllowances(resumeEnv(f),ws,mixed,at(600_000));
 assert.equal(issueApi.posts,12,"the remaining issue rows are picked up next round");assert.equal(g0501,12,"the remaining void rows are picked up next round");
 f.close();
}
console.log("Cloud single-approval automatic execution, 25 collisions, unknown/restart recovery and bounded void retry passed.");
