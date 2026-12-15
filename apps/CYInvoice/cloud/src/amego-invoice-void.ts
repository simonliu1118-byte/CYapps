// CYInvoice V3.2 Build 2: Workers-native AMEGO f0501 (發票作廢) adapter and the
// invoice state reader that follows it. Same contract as the desktop C# client:
// POST /json/f0501, data=[{CancelInvoiceNumber,CancelReason}], MD5 signature.
// A void post is idempotent at AMEGO (3050122 = already voided), so a repeated
// post can never void twice. The post never follows a redirect.
import {signOfficialInvoiceQuery,queryOfficialInvoiceReadOnly,OfficialInvoiceQueryError,type OfficialInvoiceQueryInput} from "./amego-invoice-query";

export interface OneShotInvoiceVoidInput {
  sellerInvoice:string;
  appKey:string;
  invoiceNumber:string;
  reason:string;
}
export type OneShotInvoiceVoidOutcome =
  | {kind:"accepted";code:0}
  | {kind:"answered";code:number}
  | {kind:"unknown_result"};

const INVOICE=/^[A-Z]{2}[0-9]{8}$/;
async function boundedReply(res:Response):Promise<string>{
  const length=res.headers.get("content-length");
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>32768))throw new Error("F0501_REPLY_UNCONFIRMED");
  if(!res.body)throw new Error("F0501_REPLY_UNCONFIRMED");
  const reader=res.body.getReader();
  const chunks:Uint8Array[]=[];let total=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>32768)throw new Error("F0501_REPLY_UNCONFIRMED");
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  const bytes=new Uint8Array(total);let off=0;
  for(const c of chunks){bytes.set(c,off);off+=c.byteLength;}
  return new TextDecoder("utf-8",{fatal:true}).decode(bytes);
}
export function validInvoiceVoidReason(value:unknown):value is string{
  return typeof value==="string"&&value.trim()===value&&value.length>=1&&
    [...value].length<=20&&!/[\u0000-\u001f\u007f]/u.test(value);
}
export async function postInvoiceVoidOnce(input:OneShotInvoiceVoidInput,transport:typeof fetch=fetch,
 now:()=>Date=()=>new Date(),observe?:(status?:number)=>Promise<void>):Promise<OneShotInvoiceVoidOutcome>{
  if(!input||!/^\d{8}$/.test(input.sellerInvoice)||!INVOICE.test(input.invoiceNumber)||
    !validInvoiceVoidReason(input.reason)||typeof input.appKey!=="string"||
    input.appKey.length<8||input.appKey.length>256)
    throw new Error("F0501_INPUT_INVALID");
  const clock=now();
  if(!(clock instanceof Date)||!Number.isFinite(clock.valueOf()))throw new Error("F0501_CLOCK_INVALID");
  const data=JSON.stringify([{CancelInvoiceNumber:input.invoiceNumber,CancelReason:input.reason}]);
  const time=Math.floor(clock.valueOf()/1000);
  const body=new URLSearchParams({invoice:input.sellerInvoice,data,time:String(time),
    sign:signOfficialInvoiceQuery(data,time,input.appKey)});
  let response:Response;
  try{
    response=await transport("https://invoice-api.amego.tw/json/f0501",{
      method:"POST",redirect:"manual",signal:AbortSignal.timeout(8000),
      headers:{"content-type":"application/x-www-form-urlencoded",accept:"application/json"},
      body:body.toString()});
  }catch{return{kind:"unknown_result"};}
  await observe?.(response.status);
  if(response.status>=300&&response.status<400)return{kind:"unknown_result"};
  if(!response.ok)return{kind:"unknown_result"};
  let parsed:unknown;
  try{parsed=JSON.parse(await boundedReply(response));}catch{return{kind:"unknown_result"};}
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))return{kind:"unknown_result"};
  const code=(parsed as {code?:unknown}).code;
  const v=typeof code==="number"&&Number.isSafeInteger(code)?code:
    typeof code==="string"&&/^(0|[1-9]\d{0,9})$/.test(code)?Number(code):null;
  if(v===null||v<0)return{kind:"unknown_result"};
  return v===0?{kind:"accepted",code:0}:{kind:"answered",code:v};
}

// What AMEGO currently shows for the invoice (rules shared with the desktop
// InvoiceVoidService readback).
export type OfficialInvoiceVoidView =
  | {state:"voided";evidence:string}
  | {state:"upload_failed"}
  | {state:"pending"}
  // activeAllowance: AMEGO lists an allowance on this invoice that is not voided
  // (cancel_date "0"); AMEGO would refuse the void with 3050141.
  | {state:"issued";activeAllowance:boolean}
  | {state:"not_found"}
  | {state:"unrecognized";status:number};
const PENDING_STATUSES=[1,2,3,31,32];
export async function readOfficialInvoiceVoidView(input:OfficialInvoiceQueryInput,
 transport:typeof fetch=fetch,now:()=>Date=()=>new Date()):Promise<OfficialInvoiceVoidView>{
  let snapshot;
  try{snapshot=await queryOfficialInvoiceReadOnly(input,transport,now);}
  catch(error){
    // AMEGO answered "查無資料": a definite answer, not an unknown result.
    if(error instanceof OfficialInvoiceQueryError&&error.diagnostic.providerCode===71)return{state:"not_found"};
    throw error;
  }
  const voidType=snapshot.invoiceType==="C0501"||snapshot.invoiceType==="A0501";
  if(snapshot.cancelDate>0||(voidType&&snapshot.uploadStatus===99))
    return{state:"voided",evidence:snapshot.snapshotSha256};
  if(snapshot.uploadStatus===91)return{state:"upload_failed"};
  if(snapshot.voidPending||PENDING_STATUSES.includes(snapshot.uploadStatus))return{state:"pending"};
  if(!voidType&&snapshot.uploadStatus===99)
    return{state:"issued",activeAllowance:snapshot.allowanceHistory.some(h=>h.cancelDate==="0")};
  return{state:"unrecognized",status:snapshot.uploadStatus};
}
