import assert from "node:assert/strict";

// Use the same two authenticated devices, encrypted company card and D1 adapter as invoice voids.
export async function testInvoiceIssues({fixture,bundle,baseConfig,admin,ws,devA,rawA,rawB,handleRuntimeSync}) {
  const {sql,db,usage}=await fixture();
  const {resumeUnknownIssues}=await bundle("invoice-sync-issues.ts");
  const env={...baseConfig(db,admin,"25"),API_VERSION:"1",
    IDENTITY_AUTHORITY:{invalidateCache:async()=>({workspaceId:"identity_workspace",applicationId:"CYINVOICE",available:true,invalidated:[]})}};
  const sync=async(token,invoiceIssues={},schema="25")=>{
    const response=await handleRuntimeSync(new Request("https://fake.invalid/v1/runtime/sync",{method:"POST",
      headers:{authorization:"Bearer "+token},body:JSON.stringify({synchronize:true,authorities:[],allowanceEnvironment:"test",invoiceIssues})}),
      {...env,SCHEMA_VERSION:schema});
    const body=await response.json();
    assert.equal(body.permissions.ok,true);
    return body.invoiceIssues;
  };
  const repairs=["reconciliation_failed","ambiguous_match"].map((kind,i)=>({kind,invoiceNumber:"",orderId:"synthetic"+i,
    createdUtc:"2026-12-15T00:00:00Z"}));
  assert.equal(await sync(rawA,{repairs},"24"),undefined);
  assert.equal((await sync(rawB)).rows.length,0);
  assert.equal((await sync(rawA,{repairs})).rows.length,0);
  await sync(rawA);
  const shared=(await sync(rawB)).rows;
  assert.equal(shared.length,2);
  assert.equal(shared[0].computer,"Synthetic");
  await sync(rawA,{repairs:[]});
  assert.equal((await sync(rawB)).rows.length,0);

  let now=Date.now(),queries=0,sends=0;
  const order="SYNTHETIC-A",number="AB12345678";
  const data=JSON.stringify({OrderId:order,TotalAmount:105,ProductItem:[{Description:"fixture"}]});
  const original={id:"first",orderId:order,data,seller:"12345678",sent:now-119000};
  const saved=globalThis.fetch;
  let reply=21,found=false,queryReply;
  globalThis.fetch=async(url,init)=>{
    const body=new URLSearchParams(init.body).get("data");
    if (url.endsWith("/invoice_query")) {
      queries++;
      assert.deepEqual(JSON.parse(body),{type:"order",order_id:order});
      if (queryReply) return Response.json(queryReply);
      return Response.json(found?{code:0,data:[{invoice_number:number,order_id:order,total_amount:105}]}:{code:71});
    }
    assert.ok(url.endsWith("/f0401"));
    sends++;
    assert.equal(body,data);
    return Response.json({code:reply,msg:"fixture",invoice_number:reply===0?number:""});
  };
  const resume=()=>resumeUnknownIssues(db,env.COMPANY_SETTINGS_KEY_HEX,ws,globalThis.fetch,()=>now);
  const row=id=>sql.prepare("SELECT * FROM unknown_issue_requests WHERE record_id=?").get(id);
  const realNow=Date.now;
  Date.now=()=>now;
  try {
    await sync(rawA,{attempts:[original]});
    assert.equal(sends,0);
    assert.ok(!row("first").payload.includes(order));
    // Only B is online. Each response is the snapshot preceding the background pass.
    now+=60000;
    assert.equal((await sync(rawB)).rows[0].state,"processing");
    assert.equal(sends,1);
    now+=60000;await sync(rawB);
    assert.equal(sends,1);
    reply=3040171;
    now+=60000;await Promise.all([resume(),resume()]);
    assert.equal(sends,2);
    now+=120000;await sync(rawB);
    assert.equal(sends,2);
    found=true;now+=60000;await sync(rawB);
    assert.equal((await sync(rawB)).rows.length,0);
    assert.equal(row("first").payload,null);
    assert.equal((await sync(rawA,{attempts:[original]})).outcomes[0].invoiceNumber,number);
    found=false;
    for (const code of [0,3040101,11]) {
      reply=code;
      const id=String(code);
      await sync(rawA,{attempts:[{...original,id,sent:now-120000}]});
      if (code===11) {
        assert.equal((await sync(rawB)).rows[0].state,"problem");
        found=true;now+=300000;await sync(rawB);
      }
      assert.equal(row(id).state,code===3040101?"failed":"opened");
      assert.equal(row(id).payload,null);
    }
    // 1. A successful query with the wrong amount stops, but both devices see the repair.
    const beforeSends=sends;
    queryReply={code:0,data:{invoice_number:number,order_id:order,total_amount:104}};
    await sync(rawA,{attempts:[{...original,id:"mismatch"}]});
    assert.equal(row("mismatch").next_check,null);
    for (const token of [rawA,rawB])
      assert.equal((await sync(token)).rows[0].kind,"reconciliation_failed");

    // 2. A permanent query error is not polled again.
    queryReply={code:51};
    await sync(rawA,{attempts:[{...original,id:"expired"}]});
    const afterExpiry=queries;
    now+=300000;await resume();
    assert.equal(queries,afterExpiry);
    assert.equal(row("expired").state,"repair");
    assert.equal(row("expired").next_check,null);
    // An account-setting reply on the query stays a retryable problem, not a repair.
    queryReply={code:11};
    await sync(rawA,{attempts:[{...original,id:"account"}]});
    assert.equal(row("account").state,"problem");
    assert.notEqual(row("account").next_check,null);
    sql.prepare("DELETE FROM unknown_issue_requests WHERE record_id='account'").run();

    // 3. An unreadable request does not abort the next due order.
    const {syncInvoiceIssues}=await bundle("invoice-sync-issues.ts");
    await syncInvoiceIssues(db,env.COMPANY_SETTINGS_KEY_HEX,ws,devA,"test",
      {attempts:[{...original,id:"broken"},{...original,id:"valid"}]});
    sql.prepare("UPDATE unknown_issue_requests SET payload='broken',next_check=-1 WHERE record_id='broken'").run();
    queryReply=undefined;
    await resume();
    assert.equal(row("broken").state,"repair");
    assert.equal(row("broken").next_check,null);
    assert.equal(row("valid").state,"opened");
    assert.equal(sends,beforeSends);
    sql.prepare("DELETE FROM unknown_issue_requests WHERE state='repair'").run();

    await sync(rawA,{repairs});
    sql.prepare("UPDATE devices SET status='revoked' WHERE device_id=?").run(devA);
    assert.equal((await sync(rawB)).rows.length,0);
    console.log("Invoice issue sync synthetic counters",JSON.stringify({...usage,queries,sends}));
  } finally {Date.now=realNow;globalThis.fetch=saved;sql.close();}
}
