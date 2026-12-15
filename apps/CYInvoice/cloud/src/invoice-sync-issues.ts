import {amegoCredentialsForEnvironment, decryptCompanyBusinessData, encryptCompanyBusinessData,
  loadAmegoCompanySettingsForGateway} from "./company-settings";
import {signOfficialInvoiceQuery} from "./amego-invoice-query";

type Environment = "test" | "production";
type Attempt = {id:string; orderId:string; data?:string; sent?:number; seller?:string; queryOnly?:boolean};
type Repair = {kind:string; invoiceNumber:string; orderId:string; createdUtc:string};
export type IssueReport = {attempts?:Attempt[]; repairs?:Repair[]};

export async function syncInvoiceIssues(db:D1Database, key:string, workspace:string, device:string,
  environment:Environment, report:IssueReport) {
  const {attempts=[],repairs}=report;
  if (!Array.isArray(attempts) || attempts.length>100 ||
      (repairs!==undefined && (!Array.isArray(repairs) || repairs.length>100)))
    throw new Error("INVALID_INVOICE_REPORT");
  const scope=[workspace,environment,device];
  const writes:D1PreparedStatement[]=[];
  if (repairs!==undefined) {
    writes.push(db.prepare("DELETE FROM invoice_repair_issues WHERE workspace_id=? AND environment=? AND device_id=?").bind(...scope));
    for (const r of repairs) {
      if (!["remote_not_found","ambiguous_match","reconciliation_failed"].includes(r.kind) ||
          (environment==="test" && r.kind==="remote_not_found") ||
          ![r.invoiceNumber,r.orderId,r.createdUtc].every(v=>typeof v==="string") || !Number.isFinite(Date.parse(r.createdUtc)))
        throw new Error("INVALID_REPAIR");
    }
    if (repairs.length) writes.push(db.prepare(`INSERT INTO invoice_repair_issues
      (workspace_id,environment,device_id,kind,invoice_number,order_id,created_utc)
      SELECT ?,?,?,json_extract(value,'$.kind'),json_extract(value,'$.invoiceNumber'),
        json_extract(value,'$.orderId'),json_extract(value,'$.createdUtc') FROM json_each(?)`)
      .bind(...scope,JSON.stringify(repairs)));
  }
  for (const a of attempts) {
    if (!a.id || typeof a.id!=="string" || !a.orderId || typeof a.orderId!=="string") throw new Error("INVALID_ATTEMPT");
    if (a.data===undefined) continue; // Already acknowledged. Poll only the outcome.
    if (typeof a.data!=="string" || JSON.parse(a.data).OrderId!==a.orderId || !Number.isSafeInteger(a.sent) || !a.seller)
      throw new Error("INVALID_ORIGINAL");
    const payload=await encryptCompanyBusinessData(key,workspace,`f0401/${environment}/${device}/${a.id}`,
      JSON.stringify({seller:a.seller,data:a.data}));
    writes.push(db.prepare(`INSERT INTO unknown_issue_requests
      (workspace_id,environment,device_id,record_id,order_id,state,payload,last_sent,query_only,next_check)
      VALUES(?,?,?,?,?,'processing',?,?,?,0) ON CONFLICT DO NOTHING`)
      .bind(...scope,a.id,a.orderId,payload,a.sent!,a.queryOnly?1:0));
  }
  if (writes.length) await db.batch(writes);
  const outcomes=attempts.length ? (await db.prepare(`SELECT record_id AS id,order_id AS orderId,state,
    invoice_number AS invoiceNumber,code,reason FROM unknown_issue_requests
    WHERE workspace_id=? AND environment=? AND device_id=? AND record_id IN (SELECT value FROM json_each(?)) LIMIT 100`)
    .bind(...scope,JSON.stringify(attempts.map(a=>a.id))).all()).results : [];
  const rows=await db.prepare(`SELECT CASE WHEN u.state='repair' THEN 'reconciliation_failed'
      ELSE 'unknown_issue' END AS kind,'' AS invoiceNumber,u.order_id AS orderId,
    d.display_name AS computer,u.state, u.last_sent AS created FROM unknown_issue_requests u
    JOIN devices d ON d.device_id=u.device_id
    WHERE u.workspace_id=?1 AND u.environment=?2 AND (u.next_check IS NOT NULL OR u.state='repair')
    UNION ALL SELECT r.kind,r.invoice_number,r.order_id,d.display_name,'repair',r.created_utc
    FROM invoice_repair_issues r JOIN devices d ON d.device_id=r.device_id
    WHERE r.workspace_id=?1 AND r.environment=?2 AND r.device_id<>?3 AND d.status='active'
    ORDER BY created,orderId LIMIT 200`).bind(...scope).all();
  return {outcomes,rows:rows.results};
}

type Due = {environment:Environment; device_id:string; record_id:string; order_id:string;
  payload:string; last_sent:number; query_only:number; next_check:number};
type Reply = {code:number; msg?:string; invoice_number?:string; data?:unknown};
async function post(route:"invoice_query"|"f0401", data:string, credentials:{sellerInvoice:string;appKey:string},
  transport:typeof fetch, timeMs:number):Promise<Reply> {
  const time=Math.floor(timeMs/1000);
  const body=new URLSearchParams({invoice:credentials.sellerInvoice,data,time:String(time),
    sign:signOfficialInvoiceQuery(data,time,credentials.appKey)});
  const response=await transport("https://invoice-api.amego.tw/json/"+route,{method:"POST",redirect:"manual",
    headers:{"content-type":"application/x-www-form-urlencoded"},body:body.toString(),signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw new Error("AMEGO_UNAVAILABLE");
  const reply=await response.json<Reply>();
  if (!/^\d+$/.test(String(reply.code))) throw new Error("AMEGO_UNREADABLE");
  return {...reply,code:Number(reply.code)};
}

const accountError=(code:number)=>code>=11 && code<=16 || code===19 || code===22;
export async function resumeUnknownIssues(db:D1Database, key:string, workspace:string,
  transport:typeof fetch=fetch, clock:()=>number=Date.now) {
  const due=await db.prepare(`SELECT environment,device_id,record_id,order_id,payload,last_sent,query_only,next_check
    FROM unknown_issue_requests WHERE workspace_id=? AND next_check<=? ORDER BY next_check LIMIT 10`)
    .bind(workspace,clock()).all<Due>();
  for (const row of due.results) {
    const ids=[workspace,row.environment,row.device_id,row.record_id];
    const match="workspace_id=? AND environment=? AND device_id=? AND record_id=? AND next_check=?";
    const reserved=clock()+60000;
    // The scheduled time is the claim. A concurrent device cannot run the same round.
    const claim=await db.prepare("UPDATE unknown_issue_requests SET next_check=? WHERE "+match)
      .bind(reserved,...ids,row.next_check).run();
    if (!claim.meta.changes) continue;
    const finish=async(state:string,code:number,number:string|null=null,reason:string|null=null)=>{
      await db.prepare(`UPDATE unknown_issue_requests SET state=?,code=?,invoice_number=?,reason=?,
        next_check=NULL,payload=NULL,last_sent=NULL,query_only=0 WHERE `+match)
        .bind(state,code,number,reason,...ids,reserved).run();
    };
    const problem=async(code:number|null)=> {
      await db.prepare("UPDATE unknown_issue_requests SET state='problem',code=?,next_check=? WHERE "+match)
        .bind(code,clock()+300000,...ids,reserved).run();
    };
    const repair=async(code:number|null)=>{
      await db.prepare("UPDATE unknown_issue_requests SET state='repair',code=?,next_check=NULL WHERE "+match)
        .bind(code,...ids,reserved).run();
    };
    let original:{seller:string;data:string},total:number;
    try {
      original=JSON.parse(await decryptCompanyBusinessData(key,workspace,
        `f0401/${row.environment}/${row.device_id}/${row.record_id}`,row.payload));
      total=Number(JSON.parse(original.data).TotalAmount);
    } catch { await repair(null); continue; }
    let credentials;
    try {
      const company=await loadAmegoCompanySettingsForGateway(db,workspace,key);
      credentials=amegoCredentialsForEnvironment(company,row.environment);
    } catch { await problem(null); continue; }
    if (original.seller!==credentials.sellerInvoice) { await problem(null); continue; }
    let query:Reply;
    try {
      query=await post("invoice_query",JSON.stringify({type:"order",order_id:row.order_id}),credentials,transport,clock());
    } catch { continue; }
    if ([10,18,21].includes(query.code)) continue;
    if (accountError(query.code)) { await problem(query.code); continue; }
    if (query.code===0) {
      const rows=Array.isArray(query.data)?query.data:[query.data];
      const invoice=rows[0];
      if (rows.length===1 && invoice?.invoice_number && invoice.order_id===row.order_id &&
          Number(invoice.total_amount)===total)
        await finish("opened",0,invoice.invoice_number);
      else await repair(query.code);
      continue;
    }
    if (query.code!==71) { await repair(query.code); continue; }
    const sent=clock();
    if (row.query_only || sent-row.last_sent<120000) continue;
    // Persist the send time before the network call, including when the response is lost.
    const send=await db.prepare("UPDATE unknown_issue_requests SET state='processing',last_sent=? WHERE "+match)
      .bind(sent,...ids,reserved).run();
    if (!send.meta.changes) continue;
    let reply:Reply;
    try { reply=await post("f0401",original.data,credentials,transport,sent); }
    catch { continue; }
    if (reply.code===0) {
      const data=Array.isArray(reply.data)?reply.data[0]:reply.data;
      const number=reply.invoice_number ?? (data as Reply)?.invoice_number;
      if (number) await finish("opened",0,number);
    } else if (reply.code===3040171) {
      await db.prepare("UPDATE unknown_issue_requests SET query_only=1,code=3040171 WHERE "+match)
        .bind(...ids,reserved).run();
    } else if (accountError(reply.code)) await problem(reply.code);
    else if (![10,18,21].includes(reply.code)) await finish("failed",reply.code,null,reply.msg??"");
  }
}
