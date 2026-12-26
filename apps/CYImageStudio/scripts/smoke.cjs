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
if(path==='/templates/studio/manifest.json')return r.fulfill({json:{version:1,assets:[{id:'logo',path:'placeholder.png'}],layouts:[]}});
if(path==='/templates/studio/placeholder.png')return r.fulfill({path:'public/icon-256.png'});
if(path==='/_cyid/ui/account-menu/v1.js')return r.fulfill({path:'../CYCloudIdentity/ui/account-menu/v1.js',contentType:'text/javascript; charset=utf-8'});
if(/^\/_cyid\/ui\/(side-nav|theme-switch)\/v1\.js$/.test(path))return r.fulfill({path:'../CYCloudIdentity'+path.slice(6),contentType:'text/javascript; charset=utf-8'});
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
// Empty preview hints and zone overlays must never reach exported pixels.
await p.evaluate(async()=>{
  const {scene,toggleZone}=await import('/model.js');
  const {output,object,image,trim}=await import('/compose.js');
  const doc=scene('layout_1');
  for(const key of ['ad','discount'])toggleZone(doc,key,true);
  const c=document.createElement('canvas');c.width=c.height=1080;
  const ctx=c.getContext('2d');
  ctx.drawImage(await image(output(doc,new Map())),0,0);
  if(ctx.getImageData(0,0,1080,1080).data.some(x=>x!==255))throw Error('空白輸出含預覽內容');
  ctx.clearRect(0,0,1080,1080);ctx.fillRect(60,90,120,80);
  const cut=await trim(await new Promise(resolve=>c.toBlob(resolve)));
  if(cut.width!==120||cut.height!==80)throw Error('裁切透明邊');
  ctx.clearRect(0,0,1080,1080);
  ctx.fillStyle='rgba(255,255,255,0.004)';ctx.fillRect(0,0,1,1);
  ctx.fillStyle='rgba(255,255,255,1)';ctx.fillRect(190,115,704,965);
  const noisy=await trim(await new Promise(resolve=>c.toBlob(resolve)));
  if(noisy.width!==704||noisy.height!==965)throw Error('低透明雜點裁切失敗');
  const o=object(doc.layers[0],new Map(),true,false);
  if(o.opacity!==.3)throw Error('範例字透明度');
});
await p.evaluate(async()=>{
  const {restore,backup,openStudio}=await import('/store.js');
  const store=await openStudio('OLD');
  const legacy=new JSZip();
  legacy.file('manifest.json',JSON.stringify({version:1,works:[{id:'work'}],
    assets:[{version:1,id:'photo-fixture'}],layouts:[{version:1,id:'layout_1:1',slot:1,mode:'layout_1',
      doc:{layers:[{id:'title1',x:80,y:90,size:184,rotation:7,values:['舊文字']}]}}]}));
  await restore(store,await legacy.generateAsync({type:'blob'}),[]);
  const zip=await JSZip.loadAsync(await backup(store));
  const manifest=JSON.parse(await zip.file('manifest.json').async('string'));
  const title=manifest.layouts[0].layers.find(l=>l.id==='title1');
  if('works' in manifest||manifest.assets.length||title.angle!==7||title.left!==80||title.values)
    throw Error('舊版備份還原');
});
for(let i=0;i<4;i++){
  await p.click('cy-side-nav [data-key=tab'+i+']');
  await shot(['hero','spec','gallery','free'][i]);
  const overflow=await p.locator('#fields').evaluate(e=>e.scrollHeight-e.clientHeight);
  assert.ok(overflow<=1,'tab '+i+' overflow '+overflow);
  assert.equal(await p.isVisible('#drop'),i<2);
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
  if(i===3){
    await p.click('#lock');await click('＋ 內文組');await click('靠右');await click('文字顏色');
    await p.fill('dialog input[type=text]','#123456');await click('套用');await click('刪除物件');
    await p.click('#lock');
  }
  if(i===3)for(const kind of ['主標題','副標題','內文組','備註']){
    await click('＋ '+kind);await click('＋ '+kind);
    assert.ok(await p.getByRole('button',{name:'＋ '+kind,exact:true}).isDisabled());
    await p.locator('#fields h3 button').last().click();
    await p.locator('#fields h3 button').last().click();
  }
}
await p.click('cy-side-nav [data-key=tab0]');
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

await p.click('cy-side-nav [data-key=tab1]');await p.click('cy-side-nav [data-key=tab0]');
assert.equal(await pixels()===committed,true);
const selling=p.locator('#fields input[type=text]').nth(2);
const counter=p.locator('#fields .count').first();
await selling.fill('a'.repeat(31));
assert.equal(await selling.inputValue(),'a'.repeat(30));
assert.equal(await counter.textContent(),'30／30');
await selling.fill('甲a');
assert.equal(await counter.textContent(),'3／30');
await selling.fill('甲'.repeat(16));
assert.equal((await p.locator('#fields input[type=text]').nth(2).inputValue()).length,15);
const dropHeight=()=>p.evaluate(()=>document.getElementById('drop').getBoundingClientRect().height);
const bandBefore=await dropHeight();
for(const id of ['ad','discount']){
  await p.locator('#fields .check').nth(id==='ad'?0:1).click();
  assert.ok(await p.isVisible('#'+id));
}
// Avoiding the ad strip shrinks the titles by 0.85 and lifts the orange box; the photo band shrinks a little.
const bandAfter=await dropHeight();
assert.ok(bandAfter<bandBefore&&bandAfter>=bandBefore*.85,'photo band '+bandBefore+' -> '+bandAfter);
// Observe the preview's Fabric objects, including the placeholder badge.
await p.evaluate(()=>{
  const render=fabric.Canvas.prototype.renderAll;
  fabric.Canvas.prototype.renderAll=function(...args){
    window.preview=this;
    return render.apply(this,args);
  };
});
async function checkZones(){
  for(const [i,id] of ['ad','discount'].entries()){
    assert.ok(await p.locator('#fields .check input').nth(i).isChecked());
    assert.ok(await p.isVisible('#'+id));
  }
  assert.deepEqual(await p.evaluate(()=>{
    const find=id=>window.preview.getObjects().find(o=>o.layer.id===id);
    const logo=find('logo'),box=find('subTitle').getBoundingRect(true,true);
    // Both boxes ticked: 台灣製造 is half size under the discount tag and the orange box stays below it.
    return [find('features').top,Math.round(logo.left),logo.top,Math.round(logo.getScaledHeight()),logo.top+logo.getScaledHeight()+12<=box.top+1];
  }),[899,955,105,145,true]);
  // The drop hint stays above the four selling points.
  assert.ok(await p.evaluate(()=>{
    const art=document.getElementById('art').getBoundingClientRect(),drop=document.getElementById('drop').getBoundingClientRect();
    const features=window.preview.getObjects().find(o=>o.layer.id==='features').getBoundingRect(true,true);
    return (drop.bottom-art.top)*1080/art.width<=features.top+1;
  }),'drop hint overlaps the selling points');
}
await click('兩行 大＋小');await checkZones();
assert.equal(await counter.textContent(),'30／30');
await p.click('#layouts');await p.click('#reset');await click('重設排版');await checkZones();
await click('一行主標');await checkZones();
await shot('zones');
await p.click('#layouts');await p.click('#save');await click('存到這格');
await click('覆蓋');await click('覆蓋存檔');await p.locator('dialog[open]').nth(1).waitFor({state:'hidden'});await close();
await p.click('#layouts');await p.click('#reset');await click('重設排版');
await checkZones();
for(const i of [0,1])await p.locator('#fields .check').nth(i).click();
await p.click('#layouts');await p.click('#apply');await click('套用');
await checkZones();
assert.ok(await p.isVisible('#ad')&&await p.isVisible('#discount'));
await p.click('#bg');await shot('backgrounds');await close();
// Transparent WebP fixture drawn locally. No external images or product data.
const webp=await p.evaluate(()=>{
  const c=document.createElement('canvas');c.width=400;c.height=700;
  const ctx=c.getContext('2d');
  function part(x,y,w,h,r,colors){
    const g=ctx.createLinearGradient(x,0,x+w,0);
    colors.forEach((v,i)=>g.addColorStop(i/(colors.length-1),v));
    ctx.fillStyle=g;ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fill();
  }
  const blue=['#162a3c','#436680','#567992','#385670','#283f58','#1a3146'];
  const metal=['#6d717c','#fff','#b1b6bc','#e1e6ea','#7a7e82'];
  part(84,115,232,549,38,blue);
  part(99,91,202,36,8,metal);
  part(89,31,222,74,18,blue);
  part(88,88,224,13,4,['#132636','#385266','#152939']);
  part(89,618,222,42,[0,0,32,32],metal);
  ctx.fillStyle='#ffffff';ctx.textAlign='center';ctx.font='bold 22px sans-serif';ctx.fillText('S T U D I O',200,483);
  return c.toDataURL('image/webp').split(',')[1];
});
fs.writeFileSync(out+'sample.webp',Buffer.from(webp,'base64'));
await p.click('cy-side-nav [data-key=tab1]');
for(const [i,t] of ['霧藍保溫瓶','直徑 7 cm × 高 22 cm','容量 500 ml'].entries())
  await p.locator('#fields input[type=text]').nth(i).fill(t);
await choose(()=>p.click('#photo'),out+'sample.webp');
await p.locator('.pthumb').first().click();
await p.evaluate(()=>{
  const o=window.preview.getActiveObject();
  o.set({top:363,scaleX:o.scaleX*.9,scaleY:o.scaleY*.9});o.setCoords();window.preview.fire('object:modified',{target:o});window.preview.renderAll();
});
await p.mouse.move(4,4);
assert.ok(await p.evaluate(()=>document.querySelector('#toolbar').getBoundingClientRect().top>=
  document.querySelector('#bar').getBoundingClientRect().bottom+5));
await shot('photo-tools');
await click('陰影設定');
const panel=p.locator('.shadow-popover');
await panel.locator('input[type=checkbox]').check();
const range=panel.locator('[type=range]').first(),number=panel.locator('[type=number]').first();
await range.evaluate(f=>{
  for(const v of [25,30,35]){f.value=v;f.dispatchEvent(new Event('input'))}
  f.dispatchEvent(new Event('change'));
});
await number.fill('999');await number.blur();
assert.equal(await number.inputValue(),'35');
async function compactTools(max){
  const bar=await p.locator('#toolbar').boundingBox();
  const surface=await panel.boundingBox();
  console.log('Photo UI',bar.width,bar.height,surface.width,surface.height);
  assert.ok(bar.width<=max&&surface.width===200);
  for(const el of [panel,p.locator('#toolbar')])assert.ok(await el.evaluate(e=>e.scrollWidth<=e.clientWidth));
}
await compactTools(245);
await p.mouse.move(4,4);await shot('photo-shadow');
await p.setViewportSize({width:390,height:844});
await p.waitForFunction(()=>document.querySelector('.shadow-popover').getBoundingClientRect().right<=innerWidth);
const bounds=await p.evaluate(()=>['#stage','#toolbar','.shadow-popover','#bar'].map(s=>{
  const r=document.querySelector(s).getBoundingClientRect();return [r.top,r.bottom];
}));
assert.ok(bounds.every(([top],i)=>!i||top>=bounds[i-1][1]),'mobile tools overlap');
await compactTools(300);
await shot('phone-shadow');
await p.keyboard.press('Escape');await panel.waitFor({state:'hidden'});
await shot('phone-tools');
await p.setViewportSize({width:1440,height:900});
await p.click('#undo');await p.locator('.pthumb').first().click();
assert.equal(await p.evaluate(()=>window.preview.getActiveObject().shadow.blur),20);
await p.click('#redo');await p.locator('.pthumb').first().click();
assert.equal(await p.evaluate(()=>window.preview.getActiveObject().shadow.blur),35);
await click('陰影設定');await click('關閉陰影設定');await panel.waitFor({state:'hidden'});
await p.click('cy-side-nav [data-key=tab0]');
await choose(()=>p.click('#photo'),['public/icon-256.png','public/icon-256.png']);
await p.locator('.pthumb').nth(1).click();
await click('上移一層');await click('下移一層');await click('水平置中');await click('垂直置中');
await click('陰影設定');await p.locator('.shadow-popover input[type=checkbox]').check();
await p.locator('.shadow-popover input[type=range]').first().fill('35');
assert.equal(await p.locator('.shadow-popover input[type=number]').first().inputValue(),'35');
assert.ok(await p.evaluate(()=>window.preview.getActiveObject().shadow?.blur===35),'shadow live update');
await click('刪除物件');
assert.equal(await p.locator('.pthumb').count(),1);
await p.evaluate(async()=>{
  const data=new DataTransfer(),blob=await (await fetch('/icon-256.png')).blob();
  for(const name of ['a.png','b.png'])data.items.add(new File([blob],name,{type:'image/png'}));
  document.querySelector('#stage').dispatchEvent(new DragEvent('drop',{dataTransfer:data}));
});
await p.locator('.pthumb').nth(2).waitFor();
await p.click('#download');await shot('download');
assert.match(await save('下載 1 張','single.jpg'),/^首圖-.*商品.*\.jpg$/);
await p.click('cy-side-nav [data-key=backup]');await save('匯出備份','backup.zip');
await choose(()=>click('匯入備份'),out+'backup.zip');
await Promise.all([p.waitForEvent('load'),click('匯入並重新載入')]);
await p.waitForSelector('#app');
await p.click('#layouts');await p.click('#save');await click('刪除');await click('刪除排版');
await p.getByRole('button',{name:'存到這格'}).nth(3).waitFor();await close();
await p.click('cy-side-nav [data-key=batch]');
const files=p.locator('dialog input[type=file]');
await files.first().setInputFiles(out+'products.xlsx');
await p.getByText('Excel商品',{exact:true}).first().waitFor();
await p.fill('dialog textarea','甲\tsample\tlayout_1\n乙\tsample\tspec_layout_1');
await click('讀取貼上資料');await files.nth(1).setInputFiles(out+'sample.webp');
await p.getByText('已配對').nth(1).waitFor();
await click('微調');await p.click('#finish');await shot('batch');
await click('批次下載');await click('PNG');await p.locator('dialog .opt').nth(1).click();
await save('下載 4 張（ZIP）','out.zip');await close();
const menu=p.locator('cy-account-menu');
assert.equal(await menu.getAttribute('display-name'),'測試帳號');
await menu.locator('button[aria-haspopup=menu]').click();await p.getByRole('menuitem',{name:'登出'}).waitFor();await close();
await p.setViewportSize({width:390,height:844});await shot('mobile');
assert.ok(await p.locator('#bar').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
await p.click('cy-nav-toggle button');await p.click('cy-side-nav [data-key=tab1]');await p.click('#bg');await close();
assert.deepEqual(errors,[]);
}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
