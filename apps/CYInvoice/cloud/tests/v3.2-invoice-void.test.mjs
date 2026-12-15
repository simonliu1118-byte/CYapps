import {testInvoiceIssues} from "./invoice-sync-issues.mjs";
import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";
import {createHash} from "node:crypto";
// Cross-machine invoice void: schema guards, routes, coordinator, runtime sync.
// Synthetic only: in-memory SQLite and a fake AMEGO transport.
async function bundle(path){
 const b=await build({entryPoints:["src/"+path],bundle:true,write:false,format:"esm",platform:"node",target:"node24"});
 return import("data:text/javascript;base64,"+Buffer.from(b.outputFiles[0].text).toString("base64"));
}
const {handleInvoiceVoids}=await bundle("invoice-voids-route.ts");
const {handleAllowances}=await bundle("allowances-route.ts");
const {handleRuntimeSync}=await bundle("runtime-sync.ts");
const {createEncryptedCloudAllowance:createAllowance}=await bundle("allowance-frozen-store.ts");
const {createCloudAllowanceVoidApplication:createAllowanceVoid}=await bundle("allowance-void-applications.ts");
const {createCloudInvoiceVoid:createStore}=await bundle("invoice-void-requests.ts");
const {executeCloudInvoiceVoid:execute,resumeApprovedInvoiceVoids:resume}=await bundle("invoice-void-one-shot-coordinator.ts");
const {encryptCompanyBusinessData:seal}=await bundle("company-settings.ts");

const ws="ws_invvoid",devA="dev_11111111-1111-4111-8111-111111111111",devB="dev_22222222-2222-4222-8222-222222222222";
const key="aa".repeat(32),ctx={encryptionKeyHex:key,environment:"test"};
const invoice="AB12345678",invoice2="CD87654321";
const rawA="cydev_"+"a".repeat(64),rawB="cydev_"+"b".repeat(64);
const hash=async v=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(v))),b=>b.toString(16).padStart(2,"0")).join("");
const principal=(role,id,no="1234")=>({workspaceId:"identity_workspace",employeeId:id,employeeNo:no,displayName:"合成"+id,workspaceRole:role,
 isIdentityAdmin:false,emailVerified:true,isWorkspaceSuperAdmin:role==="SUPER_ADMIN",credentialVersion:1,employeeRevision:1});
const actorOf=p=>({workspaceId:ws,employeeId:p.employeeId,employeeNo:p.employeeNo,displayName:p.displayName,workspaceRole:p.workspaceRole});
const authority=a=>({revalidate:async()=>a});

async function fixture(){
 const sql=new DatabaseSync(":memory:");
 const migrations=readdirSync("migrations").filter(x=>/^\d{4}_.*\.sql$/.test(x)).sort();
 for(const f of migrations.filter(x=>x<"0014"))sql.exec(readFileSync("migrations/"+f,"utf8"));
 sql.prepare("INSERT INTO workspaces(workspace_id,display_name) VALUES(?,'Synthetic')").run(ws);
 for(const d of [devA,devB])sql.prepare("INSERT INTO devices(device_id,workspace_id,display_name,status,employee_authority_state) VALUES(?,?,'Synthetic','active','cloud')").run(d,ws);
 sql.exec(readFileSync("maintenance/retire-built-in-for-cyid-only.sql","utf8"));
 for(const f of migrations.filter(x=>x>="0014"))sql.exec(readFileSync("migrations/"+f,"utf8"));
 const appKey=await seal(key,ws,"amego","SYNTHETIC_APP_KEY_DO_NOT_USE");
 sql.prepare(`INSERT INTO company_settings(workspace_id,seller_invoice,amego_app_key_ciphertext,revision,changed_by_employee_id,changed_by_device_id,changed_at)
  VALUES(?,'12345678',?,1,'manager',?,'2026-12-10T01:00:00.000Z')`).run(ws,appKey,devB);
 sql.prepare("UPDATE devices SET token_hash=? WHERE device_id=?").run(await hash(rawA),devA);
 sql.prepare("UPDATE devices SET token_hash=? WHERE device_id=?").run(await hash(rawB),devB);
 const usage={read:0,written:0};
 const measured=q=>/unknown_issue_requests|invoice_repair_issues|SELECT seller_invoice,revision,amego_app_key_ciphertext/.test(q);
 const runD1=(q,args)=>{const total=()=>Number(sql.prepare("SELECT total_changes() AS n").get().n);const b=total();sql.prepare(q).run(...args);const changes=total()-b;if(measured(q))usage.written+=changes;return {meta:{changes}};};
 class Statement{constructor(q){this.q=q;this.args=[];}bind(...a){this.args=a;return this;}
  async first(){const row=sql.prepare(this.q).get(...this.args);if(row&&measured(this.q))usage.read++;return row??null;}
  async all(){const results=sql.prepare(this.q).all(...this.args);if(measured(this.q))usage.read+=results.length;return {results};}
  async run(){return runD1(this.q,this.args);}}
 const db={prepare:q=>new Statement(q),async batch(parts){sql.exec("BEGIN IMMEDIATE");try{const r=parts.map(p=>runD1(p.q,p.args));sql.exec("COMMIT");return r;}catch(e){sql.exec("ROLLBACK");throw e;}}};
 return {sql,db,usage};
}
// Fake AMEGO: invoice state machine + scripted f0501 answers.
function amego(){
 const s={invoices:{[invoice]:"issued",[invoice2]:"issued"},posts:[],answers:[],applyOnAccept:true,queries:0,lastCancelReason:""};
 s.transport=async(url,options)=>{
  assert.equal(options.redirect,"manual");
  const form=new URLSearchParams(options.body);
  const data=JSON.parse(form.get("data"));
  if(url.endsWith("/invoice_query")){
   s.queries++;
   const state=s.invoices[data.invoice_number];
   if(state===undefined)return Response.json({code:71,msg:"查無資料"});
   const base={invoice_number:data.invoice_number,type:"C0401",status:99,cancel_date:0,total_amount:100,wait:[],allowance:[]};
   if(state==="voided")return Response.json({code:0,data:[{...base,cancel_date:20261210}]});
   if(state==="pending")return Response.json({code:0,data:[{...base,wait:[{invoice_type:"C0501"}]}]});
   if(state==="failed")return Response.json({code:0,data:[{...base,type:"C0501",status:91}]});
   if(state==="allowance")return Response.json({code:0,data:[{...base,allowance:[{allowance_number:"AL00000001",allowance_date:"20261201",total_amount:10,tax_amount:0,invoice_status:99,cancel_date:0}]}]});
   return Response.json({code:0,data:[base]});
  }
  if(url.endsWith("/f0501")){
   assert.equal(data.length,1);
   s.posts.push({number:data[0].CancelInvoiceNumber,reason:data[0].CancelReason});
   s.lastCancelReason=data[0].CancelReason;
   const code=s.answers.length?s.answers.shift():0;
   if(code==="lost")throw new Error("network");
   if(code===0&&s.applyOnAccept)s.invoices[data[0].CancelInvoiceNumber]="voided";
   return Response.json({code});
  }
  throw Error("unexpected url "+url);
 };
 return s;
}
const baseConfig=(db,user,schema="24")=>({DB:db,APP_ENV:"development",SCHEMA_VERSION:schema,ALLOWANCE_API_ENABLED:"true",
 COMPANY_SETTINGS_KEY_HEX:key,CYID_ENABLED:"true",IDENTITY:{},IDENTITY_APPLICATION_ID:"CYINVOICE",IDENTITY_WORKSPACE_ID:"identity_workspace",
 IDENTITY_CYINVOICE_WORKSPACE_ID:ws,cyIdContext:{revalidate:async()=>user,verifiedEmail:async()=>"synthetic@example.invalid"}});
async function call(env,action,body={},token=rawA){
 const req=new Request("https://fake.invalid/v1/invoice-voids/"+action,{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},
  body:JSON.stringify({...action==="view"?{}:{employeeNo:"1234",password:"NOT_A_REAL_PASSWORD"},...body})});
 const res=await handleInvoiceVoids(req,env);assert.ok(res);
 return {status:res.status,body:await res.json()};
}
const template=(inv)=>JSON.stringify({AllowanceNumber:"",AllowanceType:2,AllowanceDate:"20261210",TotalAmount:50,TaxAmount:0,BuyerName:"FAKE",BuyerIdentifier:"0000000000",
 ProductItem:[{OriginalInvoiceNumber:inv,OriginalInvoiceDate:20261210,OriginalDescription:"FAKE",Quantity:1,UnitPrice:50,Amount:50,Tax:0,TaxType:1}]});
const newAllowance=(id,inv=invoice)=>({workspaceId:ws,applicationId:id,deviceId:devA,environment:"test",originalInvoiceNumber:inv,allowanceDay:"20261210",
 requestedGross:50,reason:"r",unnumberedTemplateJson:template(inv)});
const fake=amego();
const savedFetch=globalThis.fetch;globalThis.fetch=(u,o)=>fake.transport(u,o);
try{
 const {sql,db}=await fixture();
 const user=principal("USER","employee","1111"),admin=principal("ADMIN","manager","2222");
 await testInvoiceIssues({fixture,bundle,baseConfig,admin,ws,devA,rawA,rawB,handleRuntimeSync});
 const employeeEnv=baseConfig(db,user),managerEnv=baseConfig(db,admin);
 const create=(env,id,extra={})=>call(env,"create",{applicationId:id,environment:"test",invoiceNumber:invoice,reason:"重複開立",paperReceiptState:"electronic",...extra});

 // schema < 24 and gates
 assert.equal((await call(baseConfig(db,user,"23"),"create",{applicationId:"void_schema_23",environment:"test",invoiceNumber:invoice,reason:"x",paperReceiptState:"electronic"})).body.error.code,"INVOICE_VOID_UPDATE_REQUIRED");
 assert.equal((await call(baseConfig(db,user,"23"),"create",{applicationId:"void_schema_23",environment:"test",invoiceNumber:invoice,reason:"x",paperReceiptState:"electronic"})).status,503);
 assert.equal((await call({...employeeEnv,ALLOWANCE_API_ENABLED:"false"},"detail",{applicationId:"void_gate_000"})).status,503);
 assert.equal((await call(employeeEnv,"create",{applicationId:"void_bad_input",environment:"test",invoiceNumber:invoice,reason:"x".repeat(11),paperReceiptState:"electronic"})).status,409);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM invoice_void_requests").get().n,0);

 // 1. electronic invoice: the requester's request is the decision and executes at once.
 const a1=await create(employeeEnv,"void_electronic_1");
 assert.equal(a1.status,200,JSON.stringify(a1.body));
 assert.equal(a1.body.status,"approved");assert.equal(a1.body.executionState,"completed");
 assert.deepEqual(fake.posts,[{number:invoice,reason:"1111-重複開立"}]);
 const row1=sql.prepare("SELECT * FROM invoice_void_requests WHERE application_id='void_electronic_1'").get();
 assert.equal(row1.approval_kind,"requester");assert.equal(row1.execution_state,"completed");
 assert.doesNotMatch(JSON.stringify(row1),/重複開立|AB12345678/,"business data is ciphertext only");
 // idempotent replay of the same id and conflicting content
 const replay=await create(employeeEnv,"void_electronic_1");
 assert.equal(replay.status,200);assert.equal(fake.posts.length,1,"completed request never posts again");
 assert.equal((await create(employeeEnv,"void_electronic_1",{reason:"別的原因"})).body.error.code,"INVOICE_VOID_APPLICATION_ID_CONFLICT");
 // AMEGO already shows it voided: refused before anything is stored.
 const dup=await create(employeeEnv,"void_electronic_2");
 assert.equal(dup.body.error.code,"INVOICE_ALREADY_VOIDED");
 // unknown invoice
 assert.equal((await create(employeeEnv,"void_missing_inv",{invoiceNumber:"ZZ00000000"})).body.error.code,"INVOICE_NOT_FOUND_AT_AMEGO");
 // An issued, not voided allowance at AMEGO: refused up front, nothing stored.
 fake.invoices.AA99999999="allowance";
 const withAllowance=await create(employeeEnv,"void_with_allowance",{invoiceNumber:"AA99999999"});
 assert.equal(withAllowance.body.error.code,"INVOICE_HAS_ACTIVE_ALLOWANCE");
 assert.equal(withAllowance.body.error.message,"此發票已有折讓，須先作廢折讓");
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM invoice_void_requests WHERE application_id='void_with_allowance'").get().n,0);

 // 2. uncollected paper proof: open, visible to every machine, approved by a manager on another device.
 const open=await create(employeeEnv,"void_paper_open1",{invoiceNumber:invoice2,paperReceiptState:"uncollected"});
 assert.equal(open.body.status,"open");assert.equal(fake.posts.length,1);
 assert.equal((await create(employeeEnv,"void_paper_open2",{invoiceNumber:invoice2,paperReceiptState:"uncollected"})).body.error.code,"INVOICE_VOID_ALREADY_ACTIVE");
 const syncEnv={...managerEnv,API_VERSION:"1",IDENTITY_AUTHORITY:{invalidateCache:async()=>({workspaceId:"identity_workspace",applicationId:"CYINVOICE",available:true,invalidated:[]})}};
 const sync=async(token=rawB,ids=[],env=syncEnv)=>(await (await handleRuntimeSync(new Request("https://fake.invalid/v1/runtime/sync",{method:"POST",
  headers:{authorization:"Bearer "+token},body:JSON.stringify({synchronize:true,authorities:[],allowanceEnvironment:"test",allowanceIds:ids})}),env)).json());
 const s1=await sync();
 const openRow=s1.unclosedAllowances.find(r=>r.application_id==="void_paper_open1");
 assert.equal(openRow.operation,"invoice_void");assert.equal(openRow.progress,"待主管核准");assert.equal(openRow.originalInvoiceNumber,invoice2);
 assert.ok(!s1.unclosedAllowances.some(r=>r.application_id==="void_electronic_1"),"completed void is not unclosed");
 assert.equal((await sync(rawA)).unclosedAllowances.find(r=>r.application_id==="void_paper_open1").operation,"invoice_void");
 // detail: manager sees rows; requester sees own; another user does not
 const detail=await call(managerEnv,"detail",{applicationId:"void_paper_open1"},rawB);
 assert.equal(detail.status,200);assert.equal(detail.body.canApprove,true);
 assert.equal(detail.body.rows.find(r=>r.label==="發票號碼").value,invoice2);
 assert.equal(detail.body.rows.find(r=>r.label==="紙本證明聯").value,"尚未收回");
 assert.equal(detail.body.rows.find(r=>r.label==="處理狀態").value,"待主管核准");
 assert.equal((await call(baseConfig(db,principal("USER","other","3333")),"detail",{applicationId:"void_paper_open1"})).status,403);
 assert.equal((await call(employeeEnv,"detail",{applicationId:"void_paper_open1"})).body.canApprove,false);
 // non-manager cannot approve
 assert.equal((await call(employeeEnv,"approve",{applicationId:"void_paper_open1"})).status,403);
 assert.equal(fake.posts.length,1);
 // manager approves from the other machine
 const approved=await call(managerEnv,"approve",{applicationId:"void_paper_open1"},rawB);
 assert.equal(approved.status,200,JSON.stringify(approved.body));assert.equal(approved.body.executionState,"completed");
 assert.equal(fake.posts.at(-1).reason,"2222-1111-重複開立","manager number, requester number, reason");
 assert.equal((await call(managerEnv,"approve",{applicationId:"void_paper_open1"},rawB)).status,409,"approval is a single decision");

 // 3. return / withdraw (退回結案)
 fake.invoices[invoice]="issued";fake.invoices[invoice2]="issued";
 await create(employeeEnv,"void_return_one1",{paperReceiptState:"uncollected"});
 assert.equal((await call(baseConfig(db,principal("USER","other","3333")),"withdraw",{applicationId:"void_return_one1",reason:"不需要"})).status,409);
 assert.equal((await call(managerEnv,"withdraw",{applicationId:"void_return_one1",reason:""})).status,400);
 assert.equal((await call(managerEnv,"withdraw",{applicationId:"void_return_one1",reason:"x".repeat(21)})).status,400);
 const returned=await call(managerEnv,"withdraw",{applicationId:"void_return_one1",reason:"紙本已找回"},rawB);
 assert.equal(returned.status,200);
 const rv=await call(managerEnv,"detail",{applicationId:"void_return_one1"},rawB);
 assert.equal(rv.body.status,"withdrawn");assert.equal(rv.body.rows.find(r=>r.label==="退回原因").value,"紙本已找回");
 assert.equal((await call(managerEnv,"approve",{applicationId:"void_return_one1"},rawB)).status,409,"returned requests can never be approved");
 // requester withdraws own request; then the invoice can be requested again
 await create(employeeEnv,"void_return_two2",{paperReceiptState:"uncollected"});
 assert.equal((await call(employeeEnv,"withdraw",{applicationId:"void_return_two2",reason:"我自己撤回"})).status,200);
 assert.ok(!(await sync()).unclosedAllowances.some(r=>r.application_id.startsWith("void_return_")));

 // 4. mutual exclusion with allowances, both directions (guard triggers, not only a pre-read)
 const A=actorOf(user);
 await createAllowance(db,newAllowance("allowance_open_aa1"),ctx,authority({...A,workspaceRole:"USER"}));
 const blocked=await create(employeeEnv,"void_blocked_aa1");
 assert.equal(blocked.status,409);assert.equal(blocked.body.error.code,"INVOICE_VOID_BLOCKED_BY_ALLOWANCE");
 assert.equal(blocked.body.error.message,"這張發票有折讓或折讓作廢尚未結案，不能作廢");
 // race: a direct insert that bypasses every pre-read is refused by the guard trigger itself
 const fp=sql.prepare("SELECT original_invoice_fingerprint f FROM allowance_frozen_requests WHERE application_id='allowance_open_aa1'").get().f;
 assert.throws(()=>sql.prepare(`INSERT INTO invoice_void_requests(application_id,workspace_id,opened_by_device_id,environment,seller_invoice,invoice_fingerprint,request_hash,frozen_ciphertext,requester_actor_id,created_at,updated_at)
  VALUES('void_race_000001',?,?, 'test','12345678',?,?,?, 'e', '2026-12-10T00:00:00.000Z','2026-12-10T00:00:00.000Z')`).run(ws,devA,fp,"b".repeat(64),"c".repeat(60)),/INVOICE_VOID_BLOCKED_BY_ALLOWANCE/);
 // an approved, still processing allowance blocks too
 sql.prepare("UPDATE allowance_applications SET status='review',revision=2,manager_actor_id='manager',actor_id='manager' WHERE application_id='allowance_open_aa1'").run();
 sql.prepare(`INSERT INTO allowance_execution_approvals(approval_id,application_id,workspace_id,reviewed_revision,request_hash,official_snapshot_hash,official_checked_at,manager_actor_id,manager_device_id,approved_at,valid_until_utc)
  SELECT 'grant_x',application_id,workspace_id,2,request_hash,?,?,'manager',?,?,'2099-01-01T00:00:00.000Z' FROM allowance_applications WHERE application_id='allowance_open_aa1'`)
  .run("c".repeat(64),"2026-12-10T01:00:00.000Z",devB,"2026-12-10T01:00:00.000Z");
 sql.prepare("UPDATE allowance_applications SET status='approved',revision=3 WHERE application_id='allowance_open_aa1'").run();
 assert.equal((await create(employeeEnv,"void_blocked_aa2")).body.error.code,"INVOICE_VOID_BLOCKED_BY_ALLOWANCE");
 sql.prepare("UPDATE allowance_applications SET execution_state='completed' WHERE application_id='allowance_open_aa1'").run();
 // an unclosed allowance void blocks as well
 const allowanceVoid={workspaceId:ws,applicationId:"allowance_void_aa1",deviceId:devA,environment:"test",allowanceNumber:"A202612100001",originalInvoiceNumber:invoice,reason:"合成"};
 await createAllowanceVoid(db,allowanceVoid,ctx,authority(A));
 assert.equal((await create(employeeEnv,"void_blocked_av1")).body.error.code,"INVOICE_VOID_BLOCKED_BY_ALLOWANCE");
 // a different invoice is not affected
 sql.prepare("UPDATE allowance_void_requests SET returned_at='2026-12-10T01:00:00.000Z',return_ciphertext='x' WHERE application_id='allowance_void_aa1'").run();
 const free=await create(employeeEnv,"void_free_invoice",{paperReceiptState:"uncollected"});
 assert.equal(free.status,200,JSON.stringify(free.body));
 // reverse direction: unclosed invoice void blocks allowance create and allowance void create
 await assert.rejects(()=>createAllowance(db,newAllowance("allowance_blocked_1"),ctx,authority(A)),/ALLOWANCE_BLOCKED_BY_INVOICE_VOID/);
 await assert.rejects(()=>createAllowanceVoid(db,{...allowanceVoid,applicationId:"allowance_void_aa2",allowanceNumber:"A202612100002"},ctx,authority(A)),/ALLOWANCE_BLOCKED_BY_INVOICE_VOID/);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM allowance_applications WHERE application_id='allowance_blocked_1'").get().n,0,"the batch rolled back");
 // allowance route maps it to 409 + Chinese message
 const allowanceReq=new Request("https://fake.invalid/v1/allowances/create",{method:"POST",headers:{authorization:"Bearer "+rawA,"content-type":"application/json"},
  body:JSON.stringify({employeeNo:"1234",password:"x",applicationId:"allowance_blocked_2",environment:"test",originalInvoiceNumber:invoice,allowanceDay:"20261210",requestedGross:50,reason:"r",unnumberedTemplateJson:template(invoice)})});
 const allowanceRes=await handleAllowances(allowanceReq,employeeEnv);
 assert.equal(allowanceRes.status,409);
 const allowanceBody=await allowanceRes.json();
 assert.equal(allowanceBody.error.code,"ALLOWANCE_BLOCKED_BY_INVOICE_VOID");assert.equal(allowanceBody.error.message,"這張發票有作廢申請尚未結案，不能折讓");
 // allowed again once the void is returned
 assert.equal((await call(managerEnv,"withdraw",{applicationId:"void_free_invoice",reason:"結案測試"},rawB)).status,200);
 await createAllowance(db,newAllowance("allowance_after_void"),ctx,authority(A));
 sql.prepare("UPDATE allowance_applications SET status='withdrawn',revision=revision+1,manager_actor_id=NULL,returned_at='2026-12-10T01:00:00.000Z',return_ciphertext='x' WHERE application_id='allowance_after_void'").run();

 // 5. coordinator: every f0501 disposition (direct execution with a controlled clock)
 const t0=new Date("2026-12-10T03:00:00.000Z");let nowMs=t0.valueOf();const clock=()=>new Date(nowMs);
 let seq=0;
 async function approvedRequest(inv=invoice2){
  const id="void_coord_"+String(++seq).padStart(4,"0");
  fake.invoices[inv]="issued";
  await createStore(db,{workspaceId:ws,applicationId:id,deviceId:devA,environment:"test",invoiceNumber:inv,reason:"原因",paperReceiptState:"collected"},ctx,authority(A),async()=>{});
  return id;
 }
 const target=id=>({workspaceId:ws,applicationId:id});
 const state=id=>sql.prepare("SELECT execution_state s,last_error e,returned_at r FROM invoice_void_requests WHERE application_id=?").get(id);
 const run=(id)=>execute(db,target(id),ctx,(u,o)=>fake.transport(u,o),clock,"t-"+id);
 const closeAll=()=>sql.prepare("UPDATE invoice_void_requests SET returned_at='2026-12-10T00:00:00.000Z',return_ciphertext='x',execution_state='completed' WHERE returned_at IS NULL AND execution_state<>'completed'").run();
 closeAll();
 for(const [code,expect] of [[3050131,["processing","AMEGO_3050131"]],[3050121,["processing","AMEGO_3050121"]],[10,["processing","AMEGO_10"]],[21,["processing","AMEGO_21"]],[16,["problem","AMEGO_16"]],[19,["problem","AMEGO_19"]]]){
  const id=await approvedRequest();fake.answers=[code];
  await run(id);
  assert.deepEqual([state(id).s,state(id).e],expect,"code "+code);
  assert.equal(state(id).r,null);closeAll();
 }
 // 3050122: AMEGO already holds the void -> completed (even when its readback still lags)
 let id=await approvedRequest();fake.answers=[3050122];fake.applyOnAccept=false;
 await run(id);assert.equal(state(id).s,"completed");assert.equal(state(id).r,null);closeAll();
 // definite refusal -> system return-and-close (stays in 上傳問題 until acknowledged)
 for(const [code,text] of [[3050126,/已超過修改期限/],[3050141,/此發票已有折讓，須先作廢折讓/],[3050125,/發票不存在/],[3050123,/已註銷/],[3050113,/超過 20 字/]]){
  id=await approvedRequest();fake.answers=[code];
  const res=await run(id);
  assert.equal(res.returned,true,"code "+code);assert.equal(state(id).s,"completed");assert.notEqual(state(id).r,null);assert.equal(state(id).e,"AMEGO_"+code);
  const shown=await (async()=>(await sync()).pendingReturnAcknowledgements.find(r=>r.application_id===id))();
  assert.equal(shown.operation,"invoice_void");assert.equal(shown.returnAcknowledgementRequired,true);
  assert.match(shown.progress,text);assert.equal(shown.originalInvoiceNumber,invoice2);
 }
 // acknowledgement: administrators only, then it disappears everywhere
 const ackId=sql.prepare("SELECT application_id a FROM invoice_void_requests WHERE last_error='AMEGO_3050126'").get().a;
 assert.equal((await call(employeeEnv,"return-acknowledge",{applicationId:ackId})).status,403);
 assert.equal((await call(managerEnv,"return-acknowledge",{applicationId:ackId},rawB)).status,200);
 assert.equal((await call(managerEnv,"return-acknowledge",{applicationId:ackId},rawB)).status,200,"idempotent");
 assert.ok(!(await sync()).pendingReturnAcknowledgements.some(r=>r.application_id===ackId));
 assert.equal((await call(managerEnv,"return-acknowledge",{applicationId:"void_electronic_1"},rawB)).status,409,"only system returns need an acknowledgement");
 const ackView=await call(managerEnv,"detail",{applicationId:ackId},rawB);
 assert.match(ackView.body.rows.find(r=>r.label==="退回確認").value,/已確認/);
 assert.throws(()=>sql.prepare("INSERT INTO allowance_return_acknowledgements(operation,application_id,workspace_id,actor_id,device_id,acknowledged_at) VALUES('invoice_void','void_electronic_1',?,'m','d','t')").run(ws),/ALLOWANCE_RETURN_ACK_SOURCE_INVALID/);
 // unknown result (lost reply): the invoice state decides
 fake.applyOnAccept=true;id=await approvedRequest();fake.answers=["lost"];
 await run(id);assert.equal(state(id).s,"processing","issued and lost reply: wait before posting again");
 closeAll();
 // accepted, AMEGO shows the void pending then voided
 id=await approvedRequest();fake.applyOnAccept=false;fake.answers=[0];
 await run(id);assert.equal(state(id).s,"processing");
 fake.invoices[invoice2]="pending";nowMs+=61_000;
 const postsBefore=fake.posts.length;await run(id);
 assert.equal(state(id).s,"processing");assert.equal(fake.posts.length,postsBefore,"pending at AMEGO never posts again");
 fake.invoices[invoice2]="voided";nowMs+=61_000;await run(id);
 assert.equal(state(id).s,"completed");assert.equal(fake.posts.length,postsBefore);closeAll();
 // status 91: upload problem, cleared automatically when AMEGO later shows the final state
 id=await approvedRequest();fake.answers=[0];fake.invoices[invoice2]="issued";fake.applyOnAccept=false;
 await run(id);fake.invoices[invoice2]="failed";nowMs+=61_000;await run(id);
 assert.deepEqual([state(id).s,state(id).e],["problem","AMEGO_UPLOAD_FAILED"]);
 let p=(await sync()).unclosedAllowances.find(r=>r.application_id===id);assert.equal(p.progress,"上傳財政部失敗");
 const postsAt91=fake.posts.length;nowMs+=301_000;await run(id);
 assert.equal(state(id).s,"problem");assert.equal(fake.posts.length,postsAt91,"91 never posts");
 fake.invoices[invoice2]="voided";nowMs+=301_000;await run(id);
 assert.deepEqual([state(id).s,state(id).e],["completed",""]);closeAll();
 // invoice missing at AMEGO -> return and close
 id=await approvedRequest();fake.invoices[invoice2]="gone";delete fake.invoices[invoice2];
 await run(id);assert.equal(state(id).e,"AMEGO_INVOICE_NOT_FOUND");assert.notEqual(state(id).r,null);
 assert.match((await sync()).pendingReturnAcknowledgements.find(r=>r.application_id===id).progress,/光貿查無此發票/);
 fake.invoices[invoice2]="issued";
 // re-POST timing: still issued after an accepted post -> not before 120 s; after a definite "retry" answer -> 60 s; no cap
 id=await approvedRequest();fake.applyOnAccept=false;fake.answers=[0,0,10,10,10,10,10];
 const base=fake.posts.length;
 await run(id);assert.equal(fake.posts.length-base,1);
 nowMs+=61_000;await run(id);assert.equal(fake.posts.length-base,1,"accepted but still issued: no repost before 120 s");
 nowMs+=60_000;await run(id);assert.equal(fake.posts.length-base,2,"repost 121 s after the last post");
 for(let i=0;i<3;i++){nowMs+=30_000;await run(id);}
 assert.equal(fake.posts.length-base,2,"spacing: never twice within 60 s");
 for(let i=0;i<6;i++){nowMs+=61_000;await run(id);}
 assert.ok(fake.posts.length-base>=6,"retry answers re-post every 60 s without any cap, got "+(fake.posts.length-base));
 assert.ok(sql.prepare("SELECT MAX(attempt) m FROM invoice_void_attempts WHERE application_id=?").get(id).m>3);
 assert.throws(()=>sql.prepare("INSERT INTO invoice_void_attempts(application_id,attempt,started_at) VALUES(?,?,?)").run(id,sql.prepare("SELECT MAX(attempt)+1 n FROM invoice_void_attempts WHERE application_id=?").get(id).n,new Date(nowMs+1000).toISOString()),/INVOICE_VOID_ATTEMPT_INVALID/);
 closeAll();

 // 6. resume: at most 10 due requests per round, honoring next_check_at
 for(let i=0;i<12;i++){
  const rid="void_resume_"+String(i).padStart(3,"0");
  await createStore(db,{workspaceId:ws,applicationId:rid,deviceId:devA,environment:"test",invoiceNumber:i%2?invoice:invoice2,reason:"原因",paperReceiptState:"collected"},ctx,authority(A),async()=>{}).catch(e=>e);
 }
 closeAll();
 const dueIds=[];
 for(let i=0;i<12;i++){
  const rid="void_due_"+String(i).padStart(5,"0");
  sql.prepare(`INSERT INTO invoice_void_requests(application_id,workspace_id,opened_by_device_id,environment,seller_invoice,invoice_fingerprint,request_hash,frozen_ciphertext,requester_actor_id,status,revision,approval_kind,manager_actor_id,manager_device_id,approved_at,created_at,updated_at)
   VALUES(?,?,?,'test','12345678',?,?,'cipher-not-used-here-0123456789012345678901234567890123456789','e','approved',2,'requester','e',?, '2026-12-10T00:00:00.000Z','2026-12-10T00:00:00.000Z','2026-12-10T00:00:00.000Z')`)
   .run(rid,ws,devA,String(i).padStart(64,"0"),String(i).padStart(64,"1"),devA);
  dueIds.push(rid);
 }
 sql.prepare("UPDATE invoice_void_requests SET next_check_at='2999-01-01T00:00:00.000Z' WHERE application_id=?").run(dueIds[11]);
 const touched=new Set();
 const countingFetch=async(u,o)=>{touched.add(u);return fake.transport(u,o);};
 await resume({...employeeEnv,COMPANY_SETTINGS_KEY_HEX:key},ws,countingFetch,()=>new Date("2026-12-10T05:00:00.000Z"));
 const attempted=sql.prepare("SELECT COUNT(*) n FROM invoice_void_requests WHERE application_id LIKE 'void_due_%' AND execution_state='problem'").get().n;
 assert.equal(attempted,10,"each round handles at most 10 due requests (the rest wait for the next round)");
 assert.equal(sql.prepare("SELECT execution_state s FROM invoice_void_requests WHERE application_id=?").get(dueIds[11]).s,"processing","a request not yet due is left alone");
 assert.ok(sql.prepare("SELECT next_check_at n FROM invoice_void_requests WHERE application_id=?").get(dueIds[0]).n>"2026-12-10T05:04:00.000Z","a problem is checked again in 300 s");
 await resume({...employeeEnv,ALLOWANCE_API_ENABLED:"false"},ws,countingFetch);
 await resume({...employeeEnv,SCHEMA_VERSION:"23"},ws,countingFetch);

 // 7. transition guards
 assert.throws(()=>sql.prepare("UPDATE invoice_void_requests SET frozen_ciphertext='x' WHERE application_id='void_electronic_1'").run(),/INVOICE_VOID_TRANSITION_INVALID/);
 assert.throws(()=>sql.prepare("UPDATE invoice_void_requests SET execution_state='processing' WHERE application_id='void_electronic_1'").run(),/INVOICE_VOID_TRANSITION_INVALID/);
 assert.throws(()=>sql.prepare("DELETE FROM invoice_void_requests WHERE application_id='void_electronic_1'").run(),/INVOICE_VOID_IMMUTABLE/);
 assert.throws(()=>sql.prepare("UPDATE invoice_void_requests SET returned_at='x',return_ciphertext='y' WHERE application_id='void_electronic_1'").run(),/INVOICE_VOID_TRANSITION_INVALID/,"a completed void cannot be returned");
 console.log("Invoice void: cross-machine create/approve/return, all f0501 dispositions, 91 follow-up, re-post timing without cap, resume, exclusion with allowances, sync and acknowledgements passed");
}finally{globalThis.fetch=savedFetch;}
