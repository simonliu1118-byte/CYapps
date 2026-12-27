// Human handling of the latest run's candidates: delete one, clear every 待確認, delete the product. The Grok trial was removed in V1.15.0.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import {createTestEnv} from './support/env.js';
import {installFakeFetcher} from './support/fake-fetcher.js';

const product = {name:'3M 紙膠',model:'1530-1',attributes:{尺寸:'1吋'},packageQuantity:12,packageUnit:'入',keyword:'1530-1'};
const title = '3M 1530-1 0.5吋／1吋 12入';   // 兩種尺寸：每筆都待確認

async function setup(t) {
  const {env,identity} = createTestEnv();
  const fetcher = installFakeFetcher();
  t.after(() => fetcher.restore());
  const sql = env.DB.sqlite, cookie = identity.cookieFor('0001');
  const send = (method,path,body,headers={cookie}) => worker.fetch(new Request('https://pricedesk.test'+path, {
    method, headers:{...headers,'content-type':'application/json'}, body:body===undefined ? undefined : JSON.stringify(body)
  }),env);
  const {product:{id}} = await (await send('POST','/api/tracked',product)).json();
  const results = Array.from({length:18},(_,i)=>({title,code:'M'+i,price:250+i,relevance:3,match_label:'型號相關',url:'https://market.example.test/'+i}));
  fetcher.respond = ({path}) => path==='/v1/momo'
    ? {status:'ok',raw_count:results.length,results}
    : {status:'ok',markets:{shopee:{status:'ok',results:[]},coupang:{status:'ok',results:[]}}};
  const run = async () => {
    sql.exec('DELETE FROM search_cache; UPDATE upstream_state SET last_request_at=0,blocked_until=0');
    assert.equal((await send('POST',`/api/tracked/${id}/run`)).status,200);
  };
  await run();
  const pending = async () => (await (await send('GET','/api/pending')).json());
  return {env,sql,send,id,run,pending,path:'/api/tracked/'+id};
}

test('刪除一筆候選只影響這一輪，下一輪會再出現', async t => {
  const f = await setup(t);
  const url = f.path+'/candidates/momo/M0';
  const runOf = () => f.sql.prepare("SELECT run_id FROM latest_candidates WHERE listing_key='M0'").get()?.run_id;
  assert.equal((await f.pending()).count,18);
  assert.equal((await f.send('DELETE',url,{runId:'old'})).status,409);
  const runId = runOf();
  assert.equal((await f.send('DELETE',url,{runId})).status,200);
  assert.equal((await f.pending()).count,17);
  await f.run();
  assert.equal((await f.pending()).count,18);
  assert.notEqual(runOf(),runId);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM audit_log WHERE action='candidate.delete'").get().n,1);
});

test('清除全部待確認：清單不完整就拒絕，同規格與價格紀錄保留', async t => {
  const f = await setup(t);
  const first = (await f.pending()).products[0].candidates.find(c => c.listingKey==='M0');
  assert.equal((await f.send('PUT',f.path+'/judgments',{source:'momo',listingKey:'M0',runId:first.runId,verdict:'same'})).status,200);
  await f.run();
  const observations = f.sql.prepare('SELECT count(*) n FROM price_observations').get().n;
  assert.ok(observations > 0);
  const {count,products:[{candidates}]} = await f.pending();
  assert.equal(count,17);
  const items = candidates.map(({source,listingKey,runId})=>({source,listingKey,runId}));
  const clear = f.path+'/candidates?group=pending';
  assert.equal((await f.send('DELETE',clear,{items:items.slice(1)})).status,409);
  assert.equal((await f.pending()).count,17);
  assert.equal((await (await f.send('DELETE',clear,{items})).json()).removed,17);
  assert.equal((await f.pending()).count,0);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM latest_candidates WHERE grp='same'").get().n,1);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM listing_judgments').get().n,1);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM price_observations').get().n,observations);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM audit_log WHERE action='candidate.clear_pending'").get().n,1);
});

test('刪除追蹤商品：移出清單與待確認，歷史保留，版本不符就拒絕', async t => {
  const f = await setup(t);
  const tracked = (await (await f.send('GET',f.path)).json()).product;
  const runs = f.sql.prepare('SELECT count(*) n FROM tracked_runs').get().n;
  assert.equal((await f.send('DELETE',f.path+'?revision=99')).status,409);
  assert.equal((await f.send('DELETE',f.path+'?revision='+tracked.revision)).status,200);
  assert.equal((await f.send('GET',f.path)).status,404);
  assert.equal((await f.send('POST',f.path+'/run')).status,404);
  assert.equal((await f.pending()).count,0);
  assert.deepEqual((await (await f.send('GET','/api/tracked')).json()).products,[]);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM tracked_runs').get().n,runs);
  assert.equal(f.sql.prepare("SELECT actor_employee_id FROM audit_log WHERE action='tracked.delete'").get().actor_employee_id,'emp-0001');
});

test('Grok 的入口都關了：機器憑證進不來，派工路徑不存在，也不再寫入 Grok 資料表', async t => {
  const f = await setup(t);
  f.env.GROK_API_TOKEN = 'test-api';
  const bot = await f.send('GET','/api/grok/tasks/any',undefined,{authorization:'Bearer test-api'});
  assert.ok([401,403].includes(bot.status),String(bot.status));
  assert.equal((await f.send('GET','/api/grok/tasks/any')).status,404);
  assert.equal((await f.send('GET','/api/grok-tasks?kind=draft')).status,404);
  assert.equal((await f.send('POST','/api/grok-tasks',{kind:'judge',productId:f.id})).status,404);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM grok_tasks').get().n,0);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM audit_log WHERE action LIKE 'grok.%'").get().n,0);
});
