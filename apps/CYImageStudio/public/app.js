import {$,el,box,row,button,input,label,picker,dialog,ask,notify,download,img,segments,json} from './ui.js';
import {navGroups} from './nav.js';
import {scene,layout,applyPreset,groupOf,modes,tabs,backgroundIds,free,arrange,copy,toggleZone,history,shadow} from './model.js';
import {renderCanvas,output,capture,image,ready,trim,photoShadow} from './compose.js';
import {fields} from './fields.js';
import {openStudio,backup,restore} from './store.js';
import {products,parseRows,excel,templateColumns} from './batch.js';

const images=new Map(),sessions=new Map();
let store,defaults,platforms,session,canvas,editing=null,items=[],saved=[],returnSession;
let shadowPopup=null,shadowLayer=null;
const doc=()=>session.value,tab=()=>groupOf(doc().mode);
const photos=()=>doc().layers.filter(l=>l.kind==='photo');
const active=()=>canvas.getActiveObject();
const find=l=>canvas.getObjects().find(o=>o.layer===l);
const presets=()=>[...saved.slice().sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)),...defaults];
const thumbnail=d=>output(d,images,150);
const photoTypes='image/png,image/jpeg,image/webp';
function checkpoint(){session.checkpoint();buttons()}
function buttons(){$('undo').disabled=!session.canUndo;$('redo').disabled=!session.canRedo}
function change(fn,select){
  if(fn){checkpoint();fn()}
  render(select);
}
function paint(select){
  renderCanvas(canvas,doc(),images,true);
  $('ad').hidden=!doc().ad;$('discount').hidden=!doc().discount;
  $('drop').hidden=tab()>1||!!photos().length;
  if(!$('drop').hidden)dropArea();
  if(select&&find(select)?.selectable)canvas.setActiveObject(find(select));
  toolbar();
}
// The "drop a product photo" hint covers the free band between the texts of the current layout, so it never sits
// on top of text and follows the avoid-zone settings. It is only a hint: photo placement itself follows the old version.
// Free band between the texts in canvas units (see dropArea).
function band(){
  const box=id=>{const l=doc().layers.find(l=>l.id===id&&!l.hidden),o=l&&find(l);return o&&o.getBoundingRect(true,true)};
  const above=tab()===0?box('subTitle')||box('title2')||box('title1'):null,below=box(tab()===0?'features':'specTitle');
  const gap=24,top=(above?above.top+above.height:0)+gap;
  return {top,bottom:Math.min(below?below.top:1080,doc().ad?940:1080)-gap};
}
function dropArea(){
  const {top,bottom}=band(),height=Math.max(0,Math.min(650,bottom-top)),width=tab()===1?height:Math.min(520,1080-48);
  Object.assign($('drop').style,{inset:'auto',left:(540-width/2)/10.8+'%',width:width/10.8+'%',
    top:(top+(bottom-top-height)/2)/10.8+'%',height:height/10.8+'%'});
}
// Hero band without the ad strip (all four layouts: 469–957). With the strip on, a new photo is scaled and placed
// in the smaller band the way the old version places it in the full one (centre 540, longest side 650).
const HERO_BAND={top:469,height:488};
function placement(width,height){
  let scale=650/Math.max(width,height),top=540;
  if(tab()===0&&doc().ad){
    const b=band(),ratio=Math.min(1,(b.bottom-b.top)/HERO_BAND.height);
    scale*=ratio;top=b.top+(540-HERO_BAND.top)*ratio;
  }
  return {scale,top};
}
function render(select){
  buttons();
  $('page').textContent=tabs[tab()];
  $('desc').textContent=editing==null?['製作商品主圖與賣點','標示商品尺寸與注意事項','編排標題與商品特色','自由加入文字與圖片'][tab()]:'微調第 '+(editing+1)+' 筆';
  $('finish').hidden=editing==null;
  $('state').textContent=doc().locked?'排版已鎖定':'未鎖定';
  $('lock').setAttribute('aria-pressed',doc().locked);
  $('nav').setAttribute('active','tab'+tab());
  fields(doc(),{change,switchMode,paint,checkpoint,add,remove});
  $('dot').replaceChildren();
  if(images.has(doc().bg))$('dot').append(img(images.get(doc().bg).src));
  paint(select);
}
function preserve(next,{keepZones=true}={}){
  if(keepZones&&tab()===0){
    for(const key of ['ad','discount']){
      if(next[key]!==doc()[key])toggleZone(next,key,doc()[key]);
    }
  }
  for(const l of next.layers){
    const old=doc().layers.find(x=>x.id===l.id);
    if(old)l.values=copy(old.values);
  }
  next.layers.unshift(...copy(photos()));return next;
}
function switchMode(mode){
  if(mode===doc().mode)return;
  if(editing!==null&&groupOf(mode)!==tab())return notify('請先完成這一列的微調。');
  const next=scene(mode,presets());
  if(groupOf(mode)===tab())session=history(preserve(next));
  else{
    sessions.set(tab(),session);session=sessions.get(groupOf(mode))||history(next);
  }
  doc().locked=true;render();
}
function add(type){
  const list=doc().layers.filter(l=>l.type===type),prev=list.at(-1);
  const index=[1,2,3].find(n=>!list.some(l=>l.id==='free-'+type+'-'+n));
  const l=free(type,index,prev?prev.top+find(prev).getScaledHeight()+20:[80,230,380,900][type]);
  if(type===2)l.top=prev?.top??380;
  change(()=>{doc().layers.push(l);if(type===2)arrange(doc().layers)},l);
}
function remove(l){
  if(l.kind!=='photo'&&l.type==null)return;
  change(()=>{doc().layers.splice(doc().layers.indexOf(l),1);if(l.type===2)arrange(doc().layers)});
}
async function photo(file){
  const bitmap=await trim(file),id='photo-'+crypto.randomUUID();
  images.set(id,bitmap);
  const {scale,top}=placement(bitmap.width,bitmap.height);
  return {id,asset:id,kind:'photo',fields:[],values:[],label:file.name,left:540,top,
    center:true,angle:0,scaleX:scale,scaleY:scale,shadow:shadow()};
}
async function upload(files){
  const list=await Promise.all(files.map(photo));
  if(list.length)change(()=>doc().layers.unshift(...list.slice().reverse()),list.at(-1));
}
function drop(target,fn){
  target.ondragover=e=>e.preventDefault();
  target.ondrop=e=>{e.preventDefault();fn([...e.dataTransfer.files])};
}
function fit(){
  const stage=$('stage'),side=Math.min(600,stage.clientWidth-36,stage.clientHeight-36);
  $('art').style.width=side*Number($('zoom').value)+'px';
  canvas.calcOffset();position();
}
function closeShadow(){
  shadowPopup?.remove();
  shadowPopup=shadowLayer=null;
  $('toolbar').querySelector('[data-tool="shadow"]')?.setAttribute('aria-expanded','false');
}
function position(){
  const o=active(),bar=$('toolbar');
  if(!o||bar.hidden)return;
  if(innerWidth<=820)return;
  const b=o.getBoundingRect(true,true),r=$('art').getBoundingClientRect(),scale=r.width/1080;
  const left=r.left+b.left*scale,right=left+b.width*scale,top=r.top+b.top*scale,bottom=top+b.height*scale;
  const clamp=(v,max)=>Math.max(8,Math.min(v,max-8));
  const x=clamp((left+right-bar.offsetWidth)/2,innerWidth-bar.offsetWidth);
  // Leave space for Fabric's rotation handle above the selection.
  const above=top-bar.offsetHeight-40*scale-14;
  const stage=$('stage').getBoundingClientRect();
  const first=Math.max(8,stage.top+6),last=Math.min(innerHeight-8,stage.bottom-6)-bar.offsetHeight;
  const anchor=above>=first?above:bottom+14<=last?bottom+14:first;
  const y=clamp(Math.min(last,anchor),innerHeight-bar.offsetHeight);
  bar.style.left=x+'px';bar.style.top=y+'px';
  if(!shadowPopup)return;
  if(o.layer!==shadowLayer)return closeShadow();
  const w=shadowPopup.offsetWidth,h=shadowPopup.offsetHeight;
  const side=right+w+20<=innerWidth?right+12:left>=w+20?left-w-12:null;
  const below=Math.max(bottom,y+bar.offsetHeight)+10;
  const py=side!==null?top:below+h+8<=innerHeight?below:y-h>=16?y-h-8:innerHeight-h-8;
  shadowPopup.style.left=clamp(side??(left+right-w)/2,innerWidth-w)+'px';
  shadowPopup.style.top=clamp(py,innerHeight-h)+'px';
}
function controls(){
  canvas=new fabric.Canvas('canvas',{preserveObjectStacking:true,selection:false,enableRetinaScaling:false,renderOnAddRemove:false});
  canvas.on('selection:created',toolbar);canvas.on('selection:updated',()=>{closeShadow();toolbar()});
  const rotateSvg='<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M25 12a10 10 0 0 0-17-4M7 20a10 10 0 0 0 17 4" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><path d="M25 12a10 10 0 0 0-17-4M7 20a10 10 0 0 0 17 4" fill="none" stroke="#303044" stroke-width="2.6" stroke-linecap="round"/><path d="M8 3v6h6M24 29v-6h-6" fill="none" stroke="#303044" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  fabric.Object.prototype.controls.mtr.cursorStyle='url("data:image/svg+xml,'+encodeURIComponent(rotateSvg)+'") 16 16, grab';
  canvas.on('selection:cleared',()=>{$('toolbar').hidden=true;closeShadow()});
  canvas.on('before:transform',checkpoint);
  for(const name of ['moving','scaling','rotating'])canvas.on('object:'+name,({target})=>{
    position();
  });
  canvas.on('object:modified',({target})=>{capture(target);position()});
  canvas.on('mouse:up',toolbar);
  window.addEventListener('scroll',position,true);
  window.addEventListener('resize',position);
  document.addEventListener('click',e=>{
    if(innerWidth<=820&&shadowPopup&&!e.target.closest('.shadow-popover,[data-tool="shadow"],.upper-canvas'))closeShadow();
  },true);
  document.addEventListener('pointerdown',e=>{
    if(innerWidth>820&&shadowPopup&&!e.target.closest('.shadow-popover,[data-tool="shadow"],.upper-canvas'))closeShadow();
  },true);
  new ResizeObserver(fit).observe($('stage'));$('zoom').onchange=fit;
  for(const action of ['undo','redo'])$(action).onclick=()=>{session[action]();render()};
  $('lock').onclick=()=>{doc().locked=!doc().locked;render()};
  $('photo').onclick=()=>picker(photoTypes,upload,true).click();drop($('stage'),upload);
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&shadowPopup){closeShadow();return}
    if(document.querySelector('dialog[open]')||e.target.matches('input,select,textarea'))return;
    const k=e.key.toLowerCase(),o=active();
    if((e.ctrlKey||e.metaKey)&&['y','z'].includes(k)){
      e.preventDefault();$(k==='y'||e.shiftKey?'redo':'undo').click();return;
    }
    if(!o)return;
    if(k==='delete')remove(o.layer);
    const d={arrowup:[0,-1],arrowdown:[0,1],arrowleft:[-1,0],arrowright:[1,0]}[k];
    if(d){
      e.preventDefault();checkpoint();
      o.left+=d[0]*(e.shiftKey?10:2);o.top+=d[1]*(e.shiftKey?10:2);
      capture(o);canvas.requestRenderAll();position();
    }
  });
}
const icons={
  horizontal:'<path d="M12 2v4m0 5v2m0 5v4"/><rect x="3" y="6" width="18" height="5" rx="1.5"/><rect x="6" y="13" width="12" height="5" rx="1.5"/>',
  vertical:'<path d="M2 12h4m5 0h2m5 0h4"/><rect x="6" y="3" width="5" height="18" rx="1.5"/><rect x="13" y="6" width="5" height="12" rx="1.5"/>',
  up:'<path d="m3 16 7 4 7-4M3 12l7 4 5-3M3 8l7-4 6 4-6 4Z"/><path d="M19 13V3m-3 3 3-3 3 3"/>',
  down:'<path d="m3 12 7 4 4-2M3 16l7 4 4-2M3 8l7-4 7 4-7 4Z"/><path d="M19 11v10m-3-3 3 3 3-3"/>',
  shadow:'<path fill="currentColor" opacity=".35" stroke="none" d="M16 8h3a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-8a3 3 0 0 1-3-3v-3h8Z"/><rect x="3" y="3" width="13" height="13" rx="3"/>',
  reset:'<path d="M4 4v6h6M4 10a8 8 0 1 1 1 7"/>',
  delete:'<path d="M3 6h18M9 6V3h6v3m-10 0 1 13q0 2 2 2h8q2 0 2-2l1-13m-9 4v7m4-7v7"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  color:'<path d="M6 16 12 3l6 13M8 12h8"/><rect x="3" y="19" width="18" height="2" rx="1" fill="currentColor"/>',
  left:'<path d="M3 5h18M3 10h12M3 15h18M3 20h10"/>',
  center:'<path d="M3 5h18M6 10h12M3 15h18M7 20h10"/>',
  right:'<path d="M3 5h18M9 10h12M3 15h18M11 20h10"/>'
};
function toolIcon(name,icon,fn){
  const b=button('',fn,'icon tool-icon');
  b.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true">'+icons[icon]+'</svg>';
  b.title=name;b.setAttribute('aria-label',name);b.dataset.tool=icon;
  return b;
}
function toolbar(){
  const o=active(),bar=$('toolbar'),strip=$('photos');
  strip.replaceChildren();
  for(const l of photos()){
    const b=button('',()=>{canvas.setActiveObject(find(l));canvas.requestRenderAll();toolbar()});
    b.className='pthumb'+(o?.layer===l?' selected':'');
    b.ariaLabel=l.label;b.append(img(images.get(l.asset).toDataURL()));strip.append(b);
  }
  strip.append(button(photos().length?'＋':'＋ 加入商品照',$('photo').onclick,'small'));
  bar.hidden=!o;bar.replaceChildren();if(!o){closeShadow();return}
  const l=o.layer;
  if(shadowLayer&&shadowLayer!==l)closeShadow();
  const act=(name,icon,fn)=>bar.append(toolIcon(name,icon,()=>change(fn,l)));
  act('水平置中','horizontal',()=>{const r=o.getBoundingRect(true,true);l.left+=540-r.left-r.width/2});
  act('垂直置中','vertical',()=>{const r=o.getBoundingRect(true,true);l.top+=540-r.top-r.height/2});
  const divider=()=>bar.append(box('tool-divider'));
  divider();
  for(const [name,icon,n] of [['上移一層','up',1],['下移一層','down',-1]])act(name,icon,()=>{
    const a=doc().layers,i=a.indexOf(l);
    let j=i+n;while(a[j]&&!find(a[j]))j+=n;
    if(a[j])[a[i],a[j]]=[a[j],a[i]];
  });
  divider();
  if(l.kind==='photo'){
    const trigger=toolIcon('陰影設定','shadow',()=>shadowPanel(l));
    trigger.append(el('span','陰影'));
    trigger.classList.toggle('on',l.shadow.enabled);
    trigger.setAttribute('aria-expanded',shadowLayer===l);
    bar.append(trigger);
  }
  if(l.kind==='content'){
    for(const [name,icon,value] of [['靠左','left','left'],['置中','center','center'],['靠右','right','right']])
    {
      const b=toolIcon(name,icon,()=>change(()=>l.align=value,l));
      b.setAttribute('aria-pressed',l.align===value);bar.append(b);
    }
  }
  if(l.type!=null)bar.append(toolIcon('文字顏色','color',()=>colorPanel(l)));
  if(l.kind==='photo'||l.kind==='content'||l.type!=null)divider();
  act('重設位置與大小','reset',()=>{
    if(l.kind==='photo'){
      const {scale:s,top}=placement(o.width,o.height);Object.assign(l,{angle:0,left:540,top,scaleX:s,scaleY:s});
    }else{
      const base=scene(doc().mode,presets());
      for(const key of ['ad','discount'])if(base[key]!==doc()[key])toggleZone(base,key,doc()[key]);
      const target=base.layers.find(x=>x.id===l.id)||free(l.type,1,80);
      for(const k of ['left','top','angle','scaleX','scaleY','width','height'])l[k]=target[k];
    }
  });
  if(l.kind==='photo'||l.type!=null){
    divider();bar.append(toolIcon('刪除物件','delete',()=>{closeShadow();remove(l)}));
  }
  position();
}
function shadowPanel(l){
  if(shadowLayer===l&&shadowPopup)return closeShadow();
  closeShadow();
  shadowLayer=l;
  const panel=shadowPopup=box('shadow-popover');
  const trigger=$('toolbar').querySelector('[data-tool="shadow"]');
  trigger.setAttribute('aria-expanded','true');
  panel.setAttribute('role','group');panel.ariaLabel='商品照陰影';
  const enabled=input('checkbox',l.shadow.enabled,v=>update('enabled',v,true));
  enabled.ariaLabel='顯示陰影';
  panel.append(box('shadow-head',el('strong','商品照陰影'),enabled,toolIcon('關閉陰影設定','close',closeShadow)));
  function update(k,v,begin){
    if(begin)checkpoint();
    l.shadow[k]=v;
    trigger.classList.toggle('on',l.shadow.enabled);
    const o=find(l);
    if(o){o.set('shadow',photoShadow(l.shadow));canvas.requestRenderAll()}
  }
  for(const [k,name,min,max] of [['blur','模糊',0,100],['x','X 偏移',-150,150],['y','Y 偏移',-150,150],['opacity','不透明度',0,100]]){
    const factor=k==='opacity'?100:1;
    const pair=['range','number'].map(type=>Object.assign(el('input'),{type,min,max,step:1,ariaLabel:name}));
    const sync=()=>{for(const f of pair)f.value=Math.round(l.shadow[k]*factor)};
    sync();
    for(const f of pair){
      // A drag or an edit in the number field is one undo operation.
      let editing=false;
      const finish=()=>{editing=false;sync()};
      f.oninput=()=>{
        if(f.value===''||!f.validity.valid)return;
        const v=f.valueAsNumber/factor;
        if(v===l.shadow[k])return;
        update(k,v,!editing);editing=true;sync();
      };
      f.onchange=f.onblur=finish;
      f.onkeydown=e=>{if(e.key==='Enter'){finish();f.blur()}};
    }
    panel.append(box('shadow-row',el('span',name),...pair,el('small',factor===100?'%':'px')));
  }
  $('toolbar').after(panel);position();
}
function colorPanel(l){
  const a=dialog('文字顏色',true);
  const chip=input('color',l.color,()=>{}),hex=input('text',l.color,()=>{});
  chip.oninput=()=>hex.value=chip.value;hex.oninput=()=>chip.value=hex.value;
  const palette=row();
  for(const color of ['#000000','#333333','#666666','#999999','#ffffff','#e74c3c','#e67e22','#f1c40f','#27ae60','#2980b9','#8e44ad','#cc4c24']){
    const b=button('',()=>chip.value=hex.value=color,'icon');b.style.backgroundColor=color;b.ariaLabel=color;palette.append(b);
  }
  a.body.append(palette,chip,hex);
  a.actions.append(button('套用',()=>{
    if(!/^#[a-f0-9]{6}$/i.test(hex.value))return notify('請填寫 # 加六位色碼。');
    change(()=>l.color=hex.value,l);a.close();
  },'primary'));
}

function backgrounds(){
  const a=dialog('選擇背景'),grid=box('bg-grid');a.body.append(grid);
  function cards(){
    grid.replaceChildren();
    [null,...backgroundIds[tab()]].forEach((id,i)=>{
      const source=images.get(id),used=doc().bg===id;
      const choose=()=>{change(()=>doc().bg=id);a.close()};
      const face=button('',choose);face.className='img';
      face.append(source?img(source.src):i?'尚無圖片':'空白');
      const actions=box('acts'),name=i===0?'空白':i===1?'公司預設':'我的背景 '+(i-1);
      const card=box('bg-card'+(used?' selected':''),face,box('name',name,used?' · 使用中':''),actions);
      card.onclick=e=>{if(!e.target.closest('button'))choose()};
      if(i>1){
        actions.append(button(source?'更換':'上傳',()=>picker(photoTypes,async([blob])=>{
          const loaded=await image(blob);await store.assets.save({id,blob});
          images.set(id,loaded);choose();
        }).click(),'small'));
        if(source)actions.append(button('刪除',()=>ask('刪除背景？','使用此背景的排版會改用空白。','刪除背景',async()=>{
          await store.assets.remove(id);images.delete(id);if(used)doc().bg=null;cards();render();
        }),'small'));
      }
      grid.append(card);
    });
  }
  cards();
}
function slots(){
  $('menu').hidePopover();
  const a=dialog('我的排版'),grid=box('slot-grid'),name=el('input',null,'input'),count=el('span','0／15','count');
  name.placeholder='存檔名稱';name.maxLength=15;name.oninput=()=>count.textContent=name.value.length+'／15';
  a.body.append(grid,row('存檔名稱',count),name,'只儲存排版與選項，不含文字與商品照。');
  async function read(){
    saved=await store.layouts.list();grid.replaceChildren();
    for(let slot=1;slot<=4;slot++){
      const mode=doc().mode,id=mode+':'+slot,r=saved.find(r=>r.id===id);
      const actions=box('acts'),view=box('img');
      if(r)view.append(img(r.thumbnail||thumbnail(applyPreset(scene(mode),r))));else view.append('空白 '+slot);
      const save=async()=>{
        const blank=copy(doc());
        blank.layers=blank.layers.filter(l=>l.kind!=='photo'&&l.kind!=='badge');
        blank.bg=null;
        await store.layouts.save({...layout(doc()),id,slot,name:name.value.trim()||r?.name||'排版 '+slot,thumbnail:thumbnail(blank)});
        await read();
      };
      if(r)actions.append(button('套用',()=>{session.replace(preserve(applyPreset(scene(mode),r),{keepZones:false}));render();a.close()},'small'),
        button('覆蓋',()=>ask('覆蓋存檔？','將取代「'+r.name+'」。','覆蓋存檔',save),'small'),
        button('刪除',()=>ask('刪除排版？','將移除「'+r.name+'」。','刪除排版',async()=>{await store.layouts.remove(id);await read()}),'small'));
      else actions.append(button('存到這格',save,'small'));
      grid.append(box('bg-card',view,el('strong',r?.name||'未使用'),el('small',r?.legacyTime||(r?new Date(r.updatedAt).toLocaleString('zh-TW'):'')),actions));
    }
  }
  read();
}
function backupDialog(){
  const a=dialog('備份與還原',true);
  a.body.append('備份包含我的排版與個人背景。匯入將覆蓋同編號的資料。',
    button('匯出備份',async()=>download(await backup(store),'CYImageStudio.zip')));
  a.actions.append(button('匯入備份',()=>picker('.zip',([file])=>ask('匯入備份？','頁面將重新載入，未儲存的編輯會消失。','匯入並重新載入',async()=>{
    await restore(store,file,backgroundIds.flat().slice(1));location.reload();
  })).click(),'primary'));
}
function filename(d){
  const val=id=>d.layers.find(l=>l.id===id)?.values[0].trim();
  const t=groupOf(d.mode);
  if(t===3)return '自由創作-'+new Date().toLocaleDateString('zh-TW').replaceAll('/','-');
  const title=val(['title1','specTitle','galleryTitle1'][t])||'未命名';
  return ['首圖','規格圖','藝廊圖'][t]+'-'+title+(val('title2')?'-'+val('title2'):'');
}
function exportPanel(rows){
  canvas.discardActiveObject();canvas.requestRenderAll();
  const a=dialog('下載圖片'),choices=box('opt-grid'),name=el('input',null,'input'),summary=el('p');
  let format='jpeg';name.value=filename(rows[0].doc);name.ariaLabel='檔名';
  const enabled=new Set([$('size').value]);
  const entries=()=>rows.flatMap((r,i)=>platforms.filter(p=>enabled.has(p.id)).map(p=>{
    const stem=rows.length===1?name.value.trim()||'未命名':(i+1)+'-'+filename(r.doc);
    return {doc:r.doc,p,file:stem.replace(/[\\/:*?"<>|]/g,'_')+'-'+p.name+'.'+(format==='jpeg'?'jpg':'png')};
  }));
  const run=button('',async()=>{
    run.disabled=true;
    try{
      const list=entries(),zip=new JSZip();
      for(const {doc:d,p,file} of list){
        const url=output(d,images,p.width,format);
        if(list.length===1){const link=el('a');link.href=url;link.download=file;link.click()}
        else zip.file(file,url.split(',')[1],{base64:true});
      }
      if(list.length>1)download(await zip.generateAsync({type:'blob'}),'CYImageStudio.zip');
      a.close();
    }finally{run.disabled=false}
  },'primary');
  function update(){
    const list=entries();run.disabled=!list.length;
    run.textContent='下載 '+list.length+' 張'+(list.length>1?'（ZIP）':'');
    summary.textContent=list.length?list[0].file+(list.length>1?' 等 '+list.length+' 張':''):'請勾選平台';
  }
  for(const p of platforms){
    const f=el('input');f.type='checkbox';f.disabled=!p.width||!p.height;f.checked=enabled.has(p.id);
    const opt=el('label',null,'opt'+(f.disabled?' off':''));opt.append(f,p.name,el('small',f.disabled?'尚未設定':p.width+' × '+p.height));
    opt.classList.toggle('on',f.checked);
    f.onchange=()=>{if(f.checked)enabled.add(p.id);else enabled.delete(p.id);opt.classList.toggle('on',f.checked);update()};
    choices.append(opt);
  }
  a.body.append('格式',segments(['JPG','PNG'],0,i=>{format=i?'png':'jpeg';update()}),'平台',choices);
  if(rows.length===1)a.body.append('檔名',name);
  name.oninput=update;a.body.append(summary);a.actions.append(run);update();
}
function finishEdit() {
  items[editing].doc=copy(doc());editing=null;
  session=returnSession;render();batchDialog();
}
const base=name=>name.toLowerCase().replace(/\.(png|jpe?g|webp)$/i,'');
const filesByName=new Map(),batchPhotos=new WeakMap();
async function match() {
  for(const item of items) {
    const file=filesByName.get(base(item.filename));
    if(!file||item.file===file) continue;
    const original=item.doc.layers.find(l=>l.kind==='photo');
    if(!batchPhotos.has(file)) batchPhotos.set(file,await photo(file));
    const l=copy(batchPhotos.get(file));
    const position=original||item.position;
    if(position){
      l.left=position.left;l.top=position.top;l.angle=position.angle;
      l.shadow=copy(position.shadow);const im=images.get(position.asset);
      const ratio=Math.max(im.width,im.height)/650;
      l.scaleX*=position.scaleX*ratio;l.scaleY*=position.scaleY*ratio;
    }
    if(original) item.doc.layers.splice(item.doc.layers.indexOf(original),1);
    item.doc.layers.unshift(l);item.file=file;
  }
  table();
}
function table() {
  const table=$('rows');if(!table) return;
  table.replaceChildren();
  const head=el('tr');
  for(const title of ['預覽','商品','照片','版型','操作']) head.append(el('th',title));
  table.append(head);
  items.forEach((item,i)=>{
    const tr=el('tr'),img=el('img'),td=el('td'),action=el('td');
    img.src=thumbnail(item.doc);img.alt=item.name;td.append(img);
    action.append(button('微調',()=>{
      returnSession=session;editing=i;session=history(copy(item.doc));doc().locked=true;render();document.querySelector('dialog[open]').close();

    }));
    tr.append(td,el('td',item.name),el('td',item.doc.layers.some(l=>l.kind==='photo')?'已配對':'缺少 '+item.filename),
      el('td',item.doc.mode),action);table.append(tr);
  });
}
function batchDialog() {
  if(editing!==null) return finishEdit();
  const {body}=dialog('批次出圖');
  const paste=el('textarea');paste.rows=3;paste.placeholder='貼上多列，欄位依序為商品名稱、圖片檔名、版型代碼、最大賣點、賣點1 至 4';
  async function load(rows) {
    items=products(rows,doc(),presets());await match();
  }
  const file=picker('.xlsx,.csv',async ([f])=>load(/\.xlsx$/i.test(f.name)?await excel(f):parseRows(await f.text())));
  const photos=async files=>{for(const f of files) filesByName.set(base(f.name),f);await match()};
  const zone=label('拖入或上傳多張商品照，依檔名配對',picker(photoTypes,photos,true));
  zone.className='drop';drop(zone,photos);
  const grid=el('table');grid.id='rows';
  const codes=el('details');codes.append(el('summary','版型代碼 · 留白時套用目前排版'));
  modes.forEach((list,i)=>codes.append(el('p',tabs[i]+'　'+list.join('、'))));
  body.append(row(button('下載 CSV 範本',()=>download(new Blob(['\uFEFF'+templateColumns.join(',')+'\r\n範例商品,1.png,layout_1,範例商品'],{type:'text/csv'}),'products.csv')),
    label('Excel / CSV',file)),codes,paste,row(button('讀取貼上資料',()=>load(parseRows(paste.value,'\t'))),
    button('批次下載',()=>items.length?exportPanel(items,true):notify('請先匯入商品',true),'primary')),
    zone,grid);
  table();
}


// 右上角帳號選單是 CYID 共用元件 <cy-account-menu>（外觀與顏色鎖在元件內）；本 App 只給姓名、角色，並處理登出。
function accountMenu(me){
  const el=$('account-menu'),form=$('logout-form');
  el.setAttribute('display-name',me.displayName);el.setAttribute('role',me.workspaceRole||'USER');
  $('account-fallback-name').textContent=me.displayName;
  el.addEventListener('cy-account-logout',()=>{el.setAttribute('signing-out','');form.requestSubmit()});
}

async function start(){
  const [me,manifest,sizes,icon]=await Promise.all([json('/api/me'),json('/templates/studio/manifest.json'),json('/platforms.json'),image('/spec-warning.png'),ready()]);
  store=await openStudio(me.employeeNo);saved=await store.layouts.list();
  defaults=manifest.layouts;platforms=sizes;
  images.set('warning',icon);
  await Promise.all(manifest.assets.map(async r=>images.set(r.id,await image('/templates/studio/'+encodeURIComponent(r.path)))));
  for(const r of await store.assets.list())if(backgroundIds.flat().slice(1).includes(r.id))images.set(r.id,await image(r.blob));
  accountMenu(me);
  const pop=$('menu');
  pop.ontoggle=()=>{
    const r=$('layouts').getBoundingClientRect();
    pop.style.left=Math.max(4,Math.min(innerWidth-pop.offsetWidth-6,r.left))+'px';
    pop.style.top=Math.max(4,Math.min(innerHeight-pop.offsetHeight-6,r.bottom+4))+'px';
  };
  const nav=$('nav'),actions={batch:batchDialog,backup:backupDialog};
  tabs.forEach((s,i)=>actions['tab'+i]=()=>switchMode(modes[i][0]));
  nav.groups=navGroups(tabs);
  nav.addEventListener('cy-nav-select',e=>actions[e.detail.key]());
  nav.addEventListener('cy-nav-home',e=>{e.preventDefault();actions.tab0()});
  // Plain buttons shown only when the component cannot load.
  nav.addEventListener('click',e=>{const key=e.target.closest('[data-nav]')?.dataset.nav;if(key)actions[key]()});
  for(const p of platforms)if(p.width&&p.height)$('size').add(new Option(p.name+' '+p.width+'×'+p.height,p.id));
  $('reset').onclick=()=>{
    $('menu').hidePopover();
    ask('重設為預設排版？','回復預設位置及標章，保留文字、商品照與避開設定。','重設排版',()=>{
      session.replace(preserve(scene(doc().mode,defaults)));render();
    });
  };
  $('save').onclick=$('apply').onclick=slots;
  $('download').onclick=()=>exportPanel([{doc:doc()}]);$('bg').onclick=backgrounds;
  $('finish').onclick=finishEdit;
  session=history(scene('layout_1',presets()));controls();
  $('loading').hidden=true;$('app').hidden=false;render();fit();
}
start().catch(e=>{$('loading').hidden=true;notify(e.message)});
