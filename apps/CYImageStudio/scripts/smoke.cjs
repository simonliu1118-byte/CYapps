// Execute in the project root after preparing public/vendor. No live services.
const {chromium}=require('playwright'),fs=require('fs'),assert=require('node:assert/strict');
const out='artifacts/';
fs.mkdirSync(out,{recursive:true});
(async()=>{
const b=await chromium.launch({channel:'chrome',headless:true});
try{
const p=await b.newPage({viewport:{width:1440,height:900}});
p.setDefaultTimeout(12000);
const errors=[];
p.on('console',m=>{if(m.type()==='error')console.error(m.text().slice(0,180))});
p.on('pageerror',e=>console.error(e.message));p.on('pageerror',e=>errors.push(e.message));
p.on('dialog',d=>{errors.push(d.message());d.dismiss()});
await p.route('**/*',async r=>{
const path=new URL(r.request().url()).pathname;
if(path==='/api/me')return r.fulfill({json:{employeeNo:'TEST',displayName:'測試帳號'}});
return r.fulfill({path:'public'+(path==='/'?'/index.html':path),headers:{'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"}});
});
const click=t=>p.getByRole('button',{name:t,exact:true}).first().click();
const shot=name=>p.screenshot({path:out+name+'.png'});
const close=()=>p.keyboard.press('Escape');
async function choose(trigger,files){
  const [picker]=await Promise.all([p.waitForEvent('filechooser'),trigger()]);
  await picker.setFiles(files);
}
async function save(label,path){
  const [download]=await Promise.all([p.waitForEvent('download'),click(label)]);
  await download.saveAs(out+path);return download.suggestedFilename();
}
await p.goto('https://studio.test/');
await p.waitForSelector('#app');
for(let i=0;i<4;i++){
  await p.click('#tab'+i);
  await shot(['hero','spec','gallery','free'][i]);
  const overflow=await p.locator('#fields').evaluate(e=>e.scrollHeight-e.clientHeight);
  assert.ok(overflow<=1,'tab '+i+' overflow '+overflow);
  if(i===1){
    assert.equal(await p.locator('.layout-card').count(),0);
    await p.click('#fields .check');
    assert.ok(await p.locator('#fields input[type=text]').last().isDisabled());
  }
  if(i===2){
    for(const card of await p.locator('.layout-card').all())await card.click();
    await click('金牌正品');await click('內文 2');await p.click('#fields .check');
    assert.equal(await p.locator('#fields .tag').count(),1);
  }
  if(i===3)for(const kind of ['主標題','副標題','內文組','備註']){
    await click('＋ '+kind);await click('＋ '+kind);
    assert.ok(await p.getByRole('button',{name:'＋ '+kind,exact:true}).isDisabled());
    await p.locator('#fields h3 button').last().click();
    await p.locator('#fields h3 button').last().click();
  }
}
await p.click('#tab0');
assert.ok(await p.locator('#fields input[type=text]').nth(1).isDisabled());
assert.ok(await p.getByRole('button',{name:'志遠嚴選'}).isDisabled());
await click('一行＋標章');await click('志遠嚴選');
await click('兩行 大＋小');await click('兩行 小＋大');await click('一行主標');
const ime=await p.context().newCDPSession(p);
const title=p.locator('#fields input[type=text]').first();
const pixels=()=>p.locator('#canvas').evaluate(c=>c.toDataURL());
await title.fill('a');
const before=await pixels();
await ime.send('Input.imeSetComposition',{text:'商品',selectionStart:2,selectionEnd:2});
await ime.send('Input.insertText',{text:'商品'});
const committed=await pixels();
assert.ok(committed!==before,'IME commit did not update the preview');

await p.click('#tab1');await p.click('#tab0');
assert.equal(await pixels()===committed,true);
await p.locator('#fields input[type=text]').nth(2).fill('甲'.repeat(16));
assert.equal((await p.locator('#fields input[type=text]').nth(2).inputValue()).length,15);
for(const id of ['ad','discount']){
  await p.locator('#fields .check').nth(id==='ad'?0:1).click();
  assert.ok(await p.isVisible('#'+id));
}
await shot('zones');
await p.click('#layouts');await p.click('#save');await click('存到這格');
await click('覆蓋');await click('覆蓋存檔');await p.locator('dialog[open]').nth(1).waitFor({state:'hidden'});await close();
await p.click('#layouts');await p.click('#reset');await click('重設排版');
await p.click('#layouts');await p.click('#apply');await click('套用');
assert.ok(await p.isVisible('#ad')&&await p.isVisible('#discount'));
await p.click('#bg');await shot('backgrounds');await close();
await choose(()=>p.click('#photo'),['public/icon-256.png','public/icon-256.png']);
await p.locator('.pthumb').nth(1).click();
await click('陰影');await click('套用');await click('刪除');
assert.equal(await p.locator('.pthumb').count(),1);
await p.click('#download');await shot('download');
assert.match(await save('下載 1 張','single.jpg'),/^首圖-.*商品.*\.jpg$/);
await p.click('#backup');await save('匯出備份','backup.zip');
await choose(()=>click('匯入備份'),out+'backup.zip');
await Promise.all([p.waitForEvent('load'),click('匯入並重新載入')]);
await p.waitForSelector('#app');
await p.click('#layouts');await p.click('#save');await click('刪除');await click('刪除排版');
await p.getByRole('button',{name:'存到這格'}).nth(3).waitFor();await close();
await p.click('#batch');
const files=p.locator('dialog input[type=file]');
await files.first().setInputFiles(out+'products.xlsx');
await p.getByText('Excel商品',{exact:true}).first().waitFor();
await p.fill('dialog textarea','甲\ticon-256.png\tlayout_1\n乙\ticon-256.png\tspec_layout_1');
await click('讀取貼上資料');await files.nth(1).setInputFiles('public/icon-256.png');
await p.getByText('已配對').nth(1).waitFor();
await click('微調');await p.click('#finish');await shot('batch');
await click('批次下載');await click('PNG');await p.locator('dialog .opt').nth(1).click();
await save('下載 4 張（ZIP）','out.zip');await close();
await p.click('#account');await p.getByText('登出',{exact:true}).waitFor();await close();
await p.setViewportSize({width:390,height:844});await shot('mobile');
await p.click('#page');await p.click('#tab1');await p.click('#bg');await close();
assert.deepEqual(errors,[]);
}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
