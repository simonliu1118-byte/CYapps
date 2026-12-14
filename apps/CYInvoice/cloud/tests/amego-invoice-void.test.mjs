import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {build} from "esbuild";
async function bundle(path){
 const b=await build({entryPoints:["src/"+path],bundle:true,write:false,format:"esm",platform:"node",target:"node24"});
 return import("data:text/javascript;base64,"+Buffer.from(b.outputFiles[0].text).toString("base64"));
}
const {postInvoiceVoidOnce:post,readOfficialInvoiceVoidView:view}=await bundle("amego-invoice-void.ts");
const {f0501Disposition:disposition,invoiceVoidReturnText}=await bundle("amego-allowance-codes.ts");
const key="SYNTHETIC_KEY_ONLY_NOT_REAL";
const now=new Date("2026-12-10T02:00:00Z");
const input={sellerInvoice:"12345678",appKey:key,invoiceNumber:"AB12345678",reason:"1234-重複開立"};
let calls=0;
function transport(url,payload,reply={code:0,msg:""}){
 return async(u,options)=>{
  calls++;
  assert.equal(u,"https://invoice-api.amego.tw/json/"+url);
  assert.equal(options.method,"POST");assert.equal(options.redirect,"manual");
  assert.equal(options.headers["content-type"],"application/x-www-form-urlencoded");
  const form=new URLSearchParams(options.body);
  assert.equal(form.get("invoice"),"12345678");
  assert.deepEqual(JSON.parse(form.get("data")),payload);
  assert.equal(form.get("time"),String(Math.floor(now.valueOf()/1000)));
  assert.equal(form.get("sign"),createHash("md5").update(form.get("data")+form.get("time")+key).digest("hex"));
  return Response.json(reply);
 };
}
const body=[{CancelInvoiceNumber:"AB12345678",CancelReason:"1234-重複開立"}];
assert.deepEqual(await post(input,transport("f0501",body),()=>now),{kind:"accepted",code:0});
assert.deepEqual(await post(input,transport("f0501",body,{code:3050122}),()=>now),{kind:"answered",code:3050122});
assert.deepEqual(await post(input,transport("f0501",body,{code:"3050126"}),()=>now),{kind:"answered",code:3050126});
assert.deepEqual(await post(input,transport("f0501",body,{code:"bad"}),()=>now),{kind:"unknown_result"});
assert.deepEqual(await post(input,async()=>{throw Error("timeout")},()=>now),{kind:"unknown_result"});
assert.deepEqual(await post(input,async()=>new Response("not json"),()=>now),{kind:"unknown_result"});
assert.deepEqual(await post(input,async()=>new Response("x".repeat(40000)),()=>now),{kind:"unknown_result"});
for(const status of [301,302,303,307,308]){
 let followed=0;
 const redirect=async(u,o)=>{assert.equal(o.redirect,"manual");followed++;return new Response("",{status,headers:{location:"https://evil.invalid/"}});};
 assert.deepEqual(await post(input,redirect,()=>now),{kind:"unknown_result"});
 assert.equal(followed,1,"a redirect is never followed or retried");
}
const before=calls;
for(const bad of [{invoiceNumber:"ab12345678"},{invoiceNumber:"AB1234567"},{reason:""},{reason:" x"},{reason:"x".repeat(21)},{reason:"a\nb"},{sellerInvoice:"1234"},{appKey:"short"}])
 await assert.rejects(()=>post({...input,...bad},transport("f0501",body),()=>now),/INPUT_INVALID/);
assert.equal(calls,before,"malformed requests never reach the network");
// 20 characters (code points) is AMEGO's limit.
assert.equal((await post({...input,reason:"字".repeat(20)},async()=>Response.json({code:0}),()=>now)).kind,"accepted");

// Disposition table (AMEGO official f0501 codes).
assert.equal(disposition(0),"accepted");assert.equal(disposition(3050122),"already_voided");
for(const c of [3050121,3050131])assert.equal(disposition(c),"wait");
for(const c of [10,18,21])assert.equal(disposition(c),"retry");
for(const c of [11,12,13,14,15,16,19,22])assert.equal(disposition(c),"configuration");
for(const c of [3050111,3050112,3050113,3050123,3050124,3050125,3050126,3050141,99999999])assert.equal(disposition(c),"returned");
assert.equal(invoiceVoidReturnText(3050141),"此發票已有折讓，須先作廢折讓");
assert.equal(invoiceVoidReturnText(3050126),"光貿回覆 3050126：已超過修改期限");

// Invoice state reader (same rules as the desktop InvoiceVoidService).
const record=(over={})=>({invoice_number:"AB12345678",type:"C0401",status:99,cancel_date:0,total_amount:100,wait:[],allowance:[],...over});
const query=reply=>async(u,o)=>{
 assert.equal(u,"https://invoice-api.amego.tw/json/invoice_query");
 return Response.json(reply);
};
const q={sellerInvoice:"12345678",appKey:key,originalInvoiceNumber:"AB12345678"};
const state=async reply=>(await view(q,query(reply),()=>now));
assert.equal((await state({code:0,data:[record()]})).state,"issued");
assert.equal((await state({code:0,data:[record()]})).activeAllowance,false);
// An allowance at AMEGO that is not voided (cancel_date 0) must be voided first.
const allowanceRow=(cancel)=>({allowance_number:"AL00000001",allowance_date:"20261201",total_amount:10,tax_amount:0,invoice_status:99,cancel_date:cancel});
assert.equal((await state({code:0,data:[record({allowance:[allowanceRow(0)]})]})).activeAllowance,true);
assert.equal((await state({code:0,data:[record({allowance:[allowanceRow(20261205)]})]})).activeAllowance,false);
assert.equal((await state({code:0,data:[record({cancel_date:20261210})]})).state,"voided");
assert.equal((await state({code:0,data:[record({type:"C0501"})]})).state,"voided");
assert.equal((await state({code:0,data:[record({type:"C0501",status:31})]})).state,"pending");
assert.equal((await state({code:0,data:[record({wait:[{invoice_type:"C0501"}]})]})).state,"pending");
assert.equal((await state({code:0,data:[record({type:"C0501",status:91})]})).state,"upload_failed");
assert.equal((await state({code:0,data:[record({type:"A0501"})]})).state,"voided");
assert.equal((await state({code:0,data:[record({status:77})]})).state,"unrecognized");
assert.equal((await state({code:71,msg:"查無資料"})).state,"not_found");
await assert.rejects(()=>state({code:51,msg:"該發票超過查詢期限"}),/OFFICIAL_QUERY_REJECTED/);
await assert.rejects(()=>view(q,async()=>{throw Error("down")},()=>now),/OFFICIAL_QUERY_UNAVAILABLE/);
console.log("AMEGO invoice void adapter: signed f0501, payload, no redirect, unknown vs definite answers, disposition table and invoice state reader passed");
