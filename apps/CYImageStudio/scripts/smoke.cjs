// Execute in the project root after preparing public/vendor. No live services.
const {chromium}=require('playwright'),fs=require('fs'),assert=require('node:assert/strict');
const out='artifacts/';
fs.mkdirSync(out,{recursive:true});
(async()=>{
const b=await chromium.launch({channel:'chrome',headless:true});
try{
const p=await b.newPage({viewport:{width:1440,height:980}});
p.setDefaultTimeout(12000);
const errors=[];p.on('pageerror',e=>errors.push(e.message));
p.on('dialog',d=>d.accept());
await p.route('**/*',async r=>{
const path=new URL(r.request().url()).pathname;
if(path==='/api/me')return r.fulfill({json:{employeeNo:'TEST',displayName:'測試帳號'}});
return r.fulfill({path:'public'+(path==='/'?'/index.html':path),headers:{'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"}});
});
const click=t=>p.getByRole('button',{name:t,exact:true}).first().click();
const close=()=>p.click('#close');
await p.goto('https://studio.test/');
await p.waitForSelector('#editor');
await p.screenshot({path:out+'hero.png'});
// Chrome may commit an IME selection without another non-composing input event.
const ime=await p.context().newCDPSession(p);
const title=p.locator('#fields input[type=text]').first();
const pixels=()=>p.locator('canvas').evaluate(c=>c.toDataURL());
await title.fill('a');
const before=await pixels();
await ime.send('Input.imeSetComposition',{text:'商品',selectionStart:2,selectionEnd:2});
await ime.send('Input.insertText',{text:'商品'});
const committed=await pixels();
assert.ok(committed!==before,'IME commit did not update the preview');
await click('規格圖');await click('首圖');
assert.equal(await title.inputValue(),'a商品');
await title.focus();
assert.ok(await pixels()===committed,'IME preview changed after returning to the tab');
await ime.detach();
await click('一行主標＋標章');await click('志遠嚴選');
await p.selectOption('#platform','momo');assert.equal(await p.locator('canvas').getAttribute('width'),'1000');await p.selectOption('#platform','shopee');
await click('規格圖');await click('排版模式 3');await p.screenshot({path:out+'spec.png'});
await click('商品藝廊圖');await p.selectOption('#options select','gallery_badge1');await p.screenshot({path:out+'gallery.png'});
await click('自由創作');await click('＋ 主標題');await click('＋ 內文組');
await p.setInputFiles('#photo','public/icon-256.png');
await p.waitForFunction(()=>document.querySelector('#layers').options.length===4);
await p.check('#tools input[type=checkbox]');
await p.screenshot({path:out+'free.png'});
await click('下載圖片');await p.selectOption('dialog select','jpg');await click('產生圖片');
const jpg=p.waitForEvent('download');await p.locator('#body button').filter({hasText:'.jpg'}).click();
await (await jpg).saveAs(out+'single.jpg');await close();
await click('儲存作品');await click('另存新作品');await p.waitForSelector('dialog',{state:'hidden'});
await click('排版存檔');await click('儲存');await p.waitForSelector('dialog img');await close();
await click('備份與還原');
const backup=p.waitForEvent('download');await click('完整備份');await (await backup).saveAs(out+'backup.zip');await close();
await click('首圖');
await click('解除排版鎖定');
const box=await p.locator('#canvas').boundingBox();
await p.mouse.move(box.x+box.width*.25,box.y+box.height*.15);
await p.mouse.down();await p.mouse.move(box.x+box.width*.27,box.y+box.height*.2);await p.mouse.up();
await p.keyboard.press('ArrowRight');await p.keyboard.press('Control+z');await p.keyboard.press('Control+y');
await p.locator('#tools input[type=number]').last().fill('12');await p.keyboard.press('Tab');
await click('選擇背景');await p.locator('dialog input').first().setInputFiles('public/icon-256.png');
await p.waitForSelector('dialog',{state:'hidden'});await click('選擇背景');await click('空白背景');
await click('批次出圖');
await p.locator('#body input[type=file]').first().setInputFiles(out+'products.xlsx');
await p.waitForFunction(()=>document.querySelector('#rows')?.innerText.includes('Excel商品'));

await p.fill('textarea','測試一\ticon-256.png\tlayout_1\n測試二\ticon-256.png\tspec_layout_2');
await click('讀取貼上資料');await p.setInputFiles('.drop input','public/icon-256.png');
await p.waitForFunction(()=>document.querySelectorAll('#rows img').length===2&&document.querySelector('#rows').innerText.split('已配對').length===3);
await p.screenshot({path:out+'batch.png'});
await click('微調');await click('完成微調並返回');await click('批次下載');
await p.locator('#body input[type=checkbox]').nth(1).check();
await click('產生圖片');const archive=p.waitForEvent('download');await click('全部下載 ZIP');await (await archive).saveAs(out+'out.zip');
await close();await click('備份與還原');
await Promise.all([p.waitForEvent('load'),p.setInputFiles('#body input',out+'backup.zip')]);
await p.waitForSelector('#editor');await click('作品紀錄');await click('開啟');await p.waitForSelector('dialog',{state:'hidden'});
await p.waitForFunction(()=>document.querySelector('#layers').options.length===4);
assert.deepEqual(errors,[]);console.log('PASS')
}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})