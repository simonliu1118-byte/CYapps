import {tabs,modes,labels,backgroundIds,groupOf,copy,shadow,layer,content,scene,history,bounds,hit,snap,applyPreset} from './model.js';
import {draw,canvasFor,encode,trim} from './compose.js';
import {openStudio,backup,restore} from './store.js';
import {excel,products,parseRows,templateColumns} from './batch.js';

const $=id=>document.getElementById(id);
const board=$('canvas'), modal=$('modal'), body=$('body');
const images=new Map(), company=new Map(), sessions=new Map();
let store,defaults,platforms,session,active,drag,items=[],editing=null,workId=null;
const doc=()=>session.value;
const tab=()=>groupOf(doc().mode);
const selected=()=>doc().layers.find(l=>l.id===active);
const locked=()=>doc().locked;
const editableBackgrounds=backgroundIds.flat().slice(1);

function el(tag,text,cls) {
  const e=document.createElement(tag);
  if(text!=null) e.textContent=text;
  if(cls) e.className=cls;
  return e;
}
function row(...children) {
  const e=el('div',null,'row');e.append(...children);return e;
}
function button(name,action,cls='') {
  const e=el('button',name,'btn '+cls);e.onclick=action;return e;
}
function input(type,value,change) {
  const e=el('input');e.type=type;
  if(type==='checkbox') e.checked=value;
  else if(value!=null) e.value=value;
  e.onchange=()=>change(type==='checkbox'?e.checked:type==='number'?e.valueAsNumber:e.value);
  return e;
}
function label(text,field) {
  const e=el('label',text+' ');e.append(field);return e;
}
function picker(accept,fn,multiple=false) {
  const f=el('input');f.type='file';f.accept=accept;f.multiple=multiple;
  f.onchange=()=>{if(f.files.length) fn([...f.files]);f.value=''};
  return f;
}
function notify(message,error=false) {
  $('status').textContent=message;$('status').className=error?'error':'';
  if(modal.open) {
    let msg=$('message');
    if(!msg){msg=el('p');msg.id='message';modal.insertBefore(msg,body)}
    msg.textContent=message;
  }
}
window.onunhandledrejection=e=>notify(e.reason.message||'操作失敗',true);
window.onerror=message=>notify(String(message),true);
function dialog(title) {
  $('modalTitle').textContent=title;body.replaceChildren();$('message')?.remove();
  if(!modal.open) modal.showModal();
}
$('close').onclick=()=>modal.close();
function download(blob,name) {
  const a=el('a');a.download=name;a.href=URL.createObjectURL(blob);a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
async function json(path) {
  const r=await fetch(path,{cache:'no-store'});
  if(!r.ok) throw Error('載入失敗，請重新登入');
  return r.json();
}
function preview(lines) { draw(board.getContext('2d'),doc(),images,selected(),lines) }
function change(fn,keep=false) {
  if(locked()&&!keep) return notify('請先解除排版鎖定');
  session.checkpoint();fn();render();
}
function openDoc(next,id=null) {
  session=history(copy(next));active=null;workId=id;render();
}
function switchMode(mode) {
  if(editing!==null) return notify('請先完成此列微調');
  sessions.set(doc().mode,{session,workId});
  const previous=sessions.get(mode);
  const source=doc();
  const sameTab=groupOf(mode)===tab();
  if(previous) {session=previous.session;workId=previous.workId;active=null;render()}
  else {
    const next=scene(mode,defaults);
    if(sameTab) {
      next.locked=source.locked;next.bg=source.bg;
      for(const l of next.layers) {
        const from=source.layers.find(x=>x.id===l.id);
        if(from){l.values=copy(from.values);l.hidden=from.hidden}
      }
      next.layers.unshift(...copy(source.layers.filter(l=>l.kind==='photo')));
    }
    openDoc(next);
  }
}
function render() {
  const t=tab(),m=doc().mode;
  $('heading').textContent=editing===null?tabs[t]:'微調第 '+(editing+1)+' 筆';
  $('tabs').replaceChildren(...tabs.map((name,i)=>{
    const b=button(name,()=>switchMode(modes[i][0]));
    b.className='nav-item'+(i===t?' active':'');return b;
  }));
  $('modes').replaceChildren();$('options').replaceChildren();
  if(t<3) modes[t].slice(0,4).forEach((mode,i)=>{
    const chosen=m===mode||(m==='layout_1_select'&&i===1);
    const b=button(t===0?labels[i]:'排版模式 '+(i+1),()=>switchMode(mode),chosen?'active':'');
    $('modes').append(b);
  });
  if(['layout_1_select','layout_1_exclusive'].includes(m)) {
    for(const [id,text] of [['layout_1_exclusive','志遠獨家'],['layout_1_select','志遠嚴選']])
      $('options').append(button(text,()=>switchMode(id),m===id?'active':''));
  }
  if(t===2) {
    const set=doc().layers.filter(l=>l.id.startsWith('gallery_badge'));
    const select=el('select');select.add(new Option('無標章',''));
    for(const l of set) select.add(new Option(l.label,l.id,false,!l.hidden));
    select.onchange=()=>change(()=>set.forEach(l=>l.hidden=l.id!==select.value),true);
    $('options').append(label('標章',select));
  }
  if(t===3) ['主標題','副標題','內文組','備註'].forEach((name,i)=>{
    $('modes').append(button('＋ '+name,()=>change(()=>{
      const n=doc().layers.length+1,y=40+(n-1)*115%800;
      const id=crypto.randomUUID(),size=[95,46,40,32][i];
      const l=i===2?content(id,n,60,y):layer(id,name+n,60,y,925,size*1.15,size,{weight:i===1?500:700});
      doc().layers.push(l);active=id;
    })));
  });
  $('fields').replaceChildren();
  for(const l of doc().layers) {
    if(l.kind==='badge'&&!l.id.startsWith('gallery_')||l.id==='specNotes'||l.kind==='content') {
      $('fields').append(label('顯示'+l.label,input('checkbox',!l.hidden,v=>change(()=>l.hidden=!v,true))));
    }
    if(l.hidden) continue;
    const group=el('div',null,l.kind==='features'?'grid':'');
    l.fields.forEach((key,i)=>{
      const f=input('text',l.values[i],()=>{});
      let checkpoint=false;
      f.onfocus=()=>{active=l.id;tools();preview()};
      f.onblur=()=>checkpoint=false;
      const commitText=()=>{
        if(!checkpoint){session.checkpoint();checkpoint=true}
        const limit=l.kind==='features'?5:l.kind==='bubble'?15:0;
        if(limit) {
          let width=0;
          const chars=Array.from(f.value);
          l.values[i]=chars.filter(c=>(width+=c.charCodeAt(0)<128 ? .55 : 1)<=limit).join('');
          if(f.value!==l.values[i]) f.value=l.values[i];
        } else l.values[i]=f.value;
        preview();
      };
      f.oninput=e=>{if(!e.isComposing) commitText()};
      f.addEventListener('compositionend',commitText);
      group.append(label(key,f));
    });
    if(group.childElementCount) $('fields').append(group);
  }
  $('lock').textContent=locked()?'解除排版鎖定':'鎖定排版';
  $('lock').setAttribute('aria-pressed',locked());
  $('batch').textContent=editing===null?'批次出圖':'完成微調並返回';
  tools();preview();
}
function tools() {
  const l=selected(),list=$('layers');
  list.replaceChildren(new Option('選取物件',''));
  for(const item of [...doc().layers].reverse()) if(!item.hidden) list.add(new Option(item.label,item.id));
  list.value=active||'';
  $('actions').replaceChildren();$('tools').replaceChildren();
  if(!l||l.hidden||(locked()&&l.kind!=='photo')) return;
  const update=fn=>change(()=>fn(l),l.kind==='photo');
  function action(name,fn) { $('actions').append(button(name,()=>update(fn),'small')) }
  function move(d) {
    const a=doc().layers,i=a.indexOf(l),j=i+d;
    if(a[j]) [a[i],a[j]]=[a[j],a[i]];
  }
  action('上移',()=>move(1));action('下移',()=>move(-1));
  action('水平置中',()=>l.x+=540-bounds(l).x);
  action('垂直置中',()=>l.y+=540-bounds(l).y);
  if(l.kind==='photo') action('重設商品圖',()=>{
    resize(l,650/Math.max(l.w,l.h));l.rotation=0;l.x=l.y=540;
  });
  if(l.kind==='content') for(const [name,align] of [['靠左','left'],['置中','center'],['靠右','right']])
    action(name,()=>l.align=align);
  if(l.fields.length) action('重設位置',()=>{
    const base=scene(doc().mode,defaults).layers.find(x=>x.id===l.id);
    if(base) Object.assign(l,base,{values:l.values});else l.values=[...l.fields];
  });
  if(l.fields.length) action('重設文字',()=>{
    const base=scene(doc().mode,defaults).layers.find(x=>x.id===l.id);
    l.values=base?.values||[...l.fields];
  });
  action('刪除',()=>{doc().layers.splice(doc().layers.indexOf(l),1);active=null});
  function number(name,value,fn,min,max,step='any') {
    const f=input('number',Number(value.toFixed(2)),v=>{
      if(Number.isFinite(v)&&f.validity.valid) update(()=>fn(v));else f.value=value;
    });
    if(min!=null) f.min=min;if(max!=null) f.max=max;f.step=step;
    $('tools').append(label(name,f));
  }
  number('寬度',l.w,v=>resize(l,v/l.w),1);
  number('旋轉 °',l.rotation,v=>l.rotation=v);
  if(l.fields.length) {
    function swatch(name,key) {
      const set=v=>/^#[a-f\d]{6}$/i.test(v)?update(()=>l[key]=v):notify('請輸入 # 加六位色碼',true);
      const hex=input('text',l[key]||'#1a1a1a',set);hex.size=7;
      $('tools').append(label(name,input('color',hex.value,set)),hex);
    }
    swatch(l.kind==='content'?'標題底色':'色彩','color');
    if(l.kind==='content') swatch('內文','bodyColor');
  }
  if(l.shadow) {
    const s=l.shadow;
    $('tools').append(label('陰影',input('checkbox',s.enabled,v=>update(()=>s.enabled=v))));
    if(s.enabled) {
      number('模糊',s.blur,v=>s.blur=v,0);
      number('X',s.x,v=>s.x=v);number('Y',s.y,v=>s.y=v);
      number('透明度 %',100-s.opacity*100,v=>s.opacity=1-v/100,0,100);
    }
  }
}
function resize(l,ratio) {
  const before=bounds(l);
  l.w*=ratio;l.h*=ratio;l.size*=ratio;
  const after=bounds(l);l.x+=before.x-after.x;l.y+=before.y-after.y;
}
$('layers').onchange=e=>{active=e.target.value;tools();preview()};
$('lock').onclick=()=>change(()=>doc().locked=!locked(),true);
$('undo').onclick=()=>{session.undo();render()};
$('redo').onclick=()=>{session.redo();render()};
$('reset').onclick=()=>{
  if(!confirm('重置為預設排版？')) return;
  const next=scene(doc().mode,defaults);
  for(const l of next.layers) {
    const old=doc().layers.find(o=>o.id===l.id);
    if(old) l.values=copy(old.values);
  }
  next.layers.unshift(...doc().layers.filter(l=>l.kind==='photo'));
  session.replace(next);active=null;render();
};
$('zoom').onchange=e=>board.style.width=e.target.value==='1'?'':e.target.value*100+'%';
function coords(e) {
  const r=board.getBoundingClientRect();
  const side=Math.min(r.width,r.height);
  return [(e.clientX-r.left-(r.width-side)/2)*1080/side,(e.clientY-r.top-(r.height-side)/2)*1080/side];
}
board.onpointerdown=e=>{
  const [x,y]=coords(e);
  const l=[...doc().layers].reverse().find(l=>(!locked()||l.kind==='photo')&&hit(l,x,y));
  active=l?.id;tools();preview();
  if(l) {
    board.setPointerCapture(e.pointerId);
    drag={l,x,y,start:copy(l),mode:e.shiftKey?'scale':e.ctrlKey?'rotate':'move'};
  }
};
board.onpointermove=e=>{
  if(!drag) return;
  const {l,x,y,start,mode}=drag,[u,v]=coords(e),b=bounds(start);
  if(!drag.changed){session.checkpoint();drag.changed=true}
  if(mode==='move') {
    l.x=start.x+u-x;l.y=start.y+v-y;
    preview(e.altKey?{}:snap(l,doc().layers));
  } else {
    if(mode==='scale') {
      Object.assign(l,start);resize(l,Math.max(1,Math.hypot(u-b.x,v-b.y))/Math.max(1,Math.hypot(x-b.x,y-b.y)));
    } else {
      l.rotation=start.rotation+(Math.atan2(v-b.y,u-b.x)-Math.atan2(y-b.y,x-b.x))*180/Math.PI;
      const end=bounds(l);l.x+=b.x-end.x;l.y+=b.y-end.y;
    }
    preview();
  }
};
board.onpointerup=board.onpointercancel=board.onlostpointercapture=()=>{drag=null;tools();preview()};
document.addEventListener('keydown',e=>{
  if(modal.open||!session||e.target.matches('input,textarea,select')) return;
  const k=e.key.toLowerCase();
  if((e.ctrlKey||e.metaKey)&&['z','y'].includes(k)) {
    e.preventDefault();$(k==='y'||e.shiftKey?'redo':'undo').click();return;
  }
  const d={arrowup:[0,-1],arrowdown:[0,1],arrowleft:[-1,0],arrowright:[1,0]}[k];
  const l=selected();
  if(l&&(!locked()||l.kind==='photo')&&d) {
    e.preventDefault();change(()=>{l.x+=d[0]*(e.shiftKey?10:1);l.y+=d[1]*(e.shiftKey?10:1)},true);
  }
  if(l&&k==='delete'&&(!locked()||l.kind==='photo')) change(()=>{doc().layers.splice(doc().layers.indexOf(l),1);active=null},true);
});

function drop(target,fn) {
  target.ondragover=e=>e.preventDefault();
  target.ondrop=e=>{e.preventDefault();fn([...e.dataTransfer.files])};
}
async function remember(id,blob) {
  const img=await createImageBitmap(blob);
  try{await store.assets.save({id,blob})}catch(e){img.close();throw e}
  images.set(id,img);
  return img;
}
async function photo(file) {
  if(!/image\/(png|jpeg)$/.test(file.type)) throw Error('商品照限 PNG 或 JPG');
  const id='photo-'+crypto.randomUUID();
  const img=await remember(id,await trim(file));
  const ratio=650/Math.max(img.width,img.height);
  return layer(id,file.name,540,540,img.width*ratio,img.height*ratio,0,
    {kind:'photo',fields:[],values:[],asset:id,center:true,shadow:shadow()});
}
async function addPhotos(files) {
  const origin=session;
  for(const file of files) {
    const l=await photo(file);origin.checkpoint();origin.value.layers.unshift(l);
    if(session===origin){active=l.id;render()}
  }
}
drop($('stage'),addPhotos);
$('photo').onchange=e=>{addPhotos([...e.target.files]);e.target.value=''};
function backgrounds() {
  dialog('選擇背景');
  const choose=id=>{change(()=>doc().bg=id,true);modal.close()};
  body.append(button('空白背景',()=>choose(null)));
  const grid=el('div',null,'grid');body.append(grid);
  backgroundIds[tab()].forEach((id,i)=>{
    const card=el('div',null,'card'),image=images.get(id);
    card.append(el('strong','背景 '+(i+1)+(id==='bg'?' · 管理員設定':'')));
    if(image) {
      const c=canvasFor({layers:[],bg:id},images,160);
      const img=el('img');img.src=c.toDataURL();img.alt='背景 '+(i+1);
      card.append(row(img,button(doc().bg===id?'已選取':'使用',()=>choose(id))));
    }
    if(id!=='bg') {
      const upload=picker('image/jpeg,image/png',async ([file])=>{
        await remember(id,file);choose(id);
      });
      card.append(label('上傳背景',upload));
      if(image) card.append(button('刪除',async()=>{
        await store.assets.remove(id);images.delete(id);
        if(company.has(id)) images.set(id,company.get(id));
        if(doc().bg===id) change(()=>doc().bg=null,true);
        backgrounds();
      }));
    }
    grid.append(card);
  });
}
$('bg').onclick=backgrounds;

function thumbnail(d) {return canvasFor(d,images,152).toDataURL('image/jpeg',.82)}
function cardFor(r) {
  const card=row();card.classList.add('card');
  if(r.thumbnail?.startsWith('data:image/')) {
    const img=el('img');img.src=r.thumbnail;img.alt='排版縮圖';card.append(img);
  }
  card.append(el('strong',r.name||'未命名'),el('small',r.legacyTime||new Date(r.updatedAt).toLocaleString('zh-TW')));
  return card;
}
async function slots() {
  dialog('排版存檔 · '+tabs[tab()]);
  const mode=doc().mode;
  const records=await store.layouts.list();
  for(let slot=1;slot<=4;slot++) {
    const id=mode+':'+slot,r=records.find(r=>r.id===id);
    const card=r?cardFor(r):row(el('strong','空白存檔格'));
    card.prepend(el('strong',String(slot)));
    const name=input('text',r?.name||'',()=>{});name.maxLength=15;name.placeholder='名稱，最多 15 字';
    card.append(name,button(r?'覆蓋':'儲存',async()=>{
      if(r&&!confirm('覆蓋這個存檔格？')) return;
      const layout=copy(doc());
      layout.layers=layout.layers.filter(l=>l.kind!=='photo');
      await store.layouts.save({id,mode,slot,name:name.value||'排版 '+slot,doc:layout,thumbnail:thumbnail(layout)});
      slots();
    }));
    if(r) card.append(button('讀取',()=>{
      const next=r.doc?copy(r.doc):applyPreset(scene(mode),r);
      next.layers.unshift(...doc().layers.filter(l=>l.kind==='photo'));
      session.replace(next);active=null;modal.close();render();
    }),button('刪除',async()=>{if(confirm('刪除此排版？')){await store.layouts.remove(id);slots()}}));
    body.append(card);
  }
}
$('slots').onclick=slots;
$('save').onclick=async()=>{
  dialog('儲存作品');
  const existing=workId?await store.works.get(workId):null;
  const name=input('text',existing?.name||doc().layers.find(l=>l.kind==='text')?.values[0]||'新作品',()=>{});
  async function save(id) {
    const r=await store.works.save({id,name:name.value,doc:copy(doc()),thumbnail:thumbnail(doc())});
    workId=r.id;modal.close();notify('作品已儲存於此瀏覽器');
  }
  body.append(label('作品名稱',name),button('另存新作品',()=>save(null),'primary'));
  if(existing) body.append(button('更新原作品',()=>save(existing.id)));
};
$('works').onclick=async function listWorks(){
  if(editing!==null) return notify('請先完成此列微調');
  dialog('作品紀錄');
  const works=await store.works.list();
  if(!works.length) body.append(el('p','尚無作品，請先在畫布上方儲存作品。'));
  for(const r of works.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))) {
    const card=cardFor(r);
    card.append(button('開啟',async()=>{
      for(const l of r.doc.layers) if(l.kind==='photo'&&!images.has(l.asset)) {
        const asset=await store.assets.get(l.asset);
        if(!asset) throw Error('作品缺少商品圖，請先匯入完整備份');
        images.set(l.asset,await createImageBitmap(asset.blob));
      }
      openDoc(r.doc,r.id);modal.close();
    }),
      button('刪除',async()=>{if(confirm('刪除此作品？')){await store.works.remove(r.id);listWorks()}}));
    body.append(card);
  }
};
$('backup').onclick=()=>{
  dialog('備份與還原');
  body.append(el('p','完整備份包含此帳號的本機圖片、背景、作品與排版。分享排版時僅匯出排版與使用的自訂背景。'),
    row(...[false,true].map(only=>button(only?'匯出排版':'完整備份',async()=>{
      download(await backup(store,only),only?'layouts.zip':'studio.zip');
    }))),label('匯入 ZIP',picker('.zip',async ([file])=>{
      if(!confirm('匯入會覆蓋相同編號的存檔及背景，並重新載入頁面。請先儲存作品。')) return;
      await restore(store,file,editableBackgrounds);location.reload();
    })));
};
function exportPanel(entries,batch=false) {
  dialog(batch?'批次下載':'下載圖片');
  const checks=[];
  for(const p of platforms) {
    const box=input('checkbox',p.id===$('platform').value,()=>{});
    box.disabled=!(p.width&&p.height);checks.push([box,p]);
    body.append(label(p.name+(box.disabled?' · 尚未設定':' · '+p.width+' × '+p.height),box));
  }
  const format=el('select');format.add(new Option('PNG','png'));format.add(new Option('JPG','jpg'));
  const run=button('產生圖片',async()=>{
    const chosen=checks.filter(([box])=>box.checked&&!box.disabled);
    if(!chosen.length) return notify('請選擇輸出平台',true);
    run.disabled=true;
    try {
      const ext=format.value,zip=new JSZip();links.replaceChildren();
      for(const [i,item] of entries.entries()) {
        const stem=(item.name||'商品圖').replace(/[\\/:*?"<>|]/g,'_');
        for(const [,p] of chosen) {
          const blob=await encode(canvasFor(item.doc,images,p.width,p.height),ext==='png'?'image/png':'image/jpeg');
          const name=(batch?(i+1)+'_':'')+stem+'_'+p.name+'_'+p.width+'x'+p.height+'.'+ext;
          zip.file(name,blob);links.append(row(button(name,()=>download(blob,name))));
        }
      }
      links.prepend(button('全部下載 ZIP',async()=>download(await zip.generateAsync({type:'blob'}),'CYImageStudio.zip'),'primary'));
    } finally {run.disabled=false}
  },'primary');
  const links=el('div');
  body.append(row(label('檔案格式',format),run),links);
  if(batch) body.append(button('返回批次清單',batchDialog));
}
$('export').onclick=()=>exportPanel([{name:doc().layers.find(l=>l.kind==='text')?.values[0],doc:doc()}]);

let returnSession;
function finishEdit() {
  items[editing].doc=copy(doc());editing=null;
  ({session,workId}=returnSession);active=null;render();batchDialog();
}
const base=name=>name.toLowerCase().replace(/\.(png|jpe?g)$/i,'');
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
      l.x=position.x;l.y=position.y;l.rotation=position.rotation;
      l.shadow=copy(position.shadow);resize(l,Math.max(position.w,position.h)/Math.max(l.w,l.h));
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
      returnSession={session,workId};editing=i;openDoc(item.doc);modal.close();
      notify('編輯後按「完成微調並返回」回到清單。');
    }));
    tr.append(td,el('td',item.name),el('td',item.doc.layers.some(l=>l.kind==='photo')?'已配對':'缺少 '+item.filename),
      el('td',item.doc.mode),action);table.append(tr);
  });
}
function batchDialog() {
  if(editing!==null) return finishEdit();
  dialog('批次出圖');
  const paste=el('textarea');paste.rows=3;paste.placeholder='貼上多列，欄位依序為商品名稱、圖片檔名、版型代碼、最大賣點、賣點1 至 4';
  async function load(rows) {
    items=products(rows,doc(),defaults);await match();
  }
  const file=picker('.xlsx,.csv',async ([f])=>load(/\.xlsx$/i.test(f.name)?await excel(f):parseRows(await f.text())));
  const photos=async files=>{for(const f of files) filesByName.set(base(f.name),f);await match()};
  const zone=label('拖入或選擇多張商品照，依檔名配對',picker('image/png,image/jpeg',photos,true));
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
$('batch').onclick=batchDialog;

async function start() {
  window.addEventListener('pageshow',event=>{if(event.persisted) location.reload()});
  const me=await json('/api/me');
  $('who').textContent=me.displayName+'（'+me.employeeNo+'）';
  const [manifest,db,sizes]=await Promise.all([json('/templates/studio/manifest.json'),
    openStudio(me.employeeNo),json('/platforms.json'),document.fonts.load('900 95px "Studio TC"','商品圖')]);
  store=db;defaults=manifest.layouts;platforms=sizes;
  for(const p of platforms) {
    const option=new Option(p.name+(p.width?' '+p.width+' × '+p.height:'（未設定）'),p.id);
    option.disabled=!(p.width&&p.height);$('platform').add(option);
  }
  $('platform').onchange=()=>{
    const p=platforms[$('platform').selectedIndex];
    board.width=p.width;board.height=p.height;preview();
  };
  await Promise.all(manifest.assets.map(async a=>{
    const res=await fetch('/templates/studio/'+encodeURIComponent(a.path));
    if(!res.ok) throw Error('共用素材無法載入');
    const bitmap=await createImageBitmap(await res.blob());
    company.set(a.id,bitmap);images.set(a.id,bitmap);
  }));
  for(const id of await store.assets.ids()) if(editableBackgrounds.includes(id)) {
    const r=await store.assets.get(id);
    images.set(id,await createImageBitmap(r.blob));
  }
  openDoc(scene('layout_1',defaults));$('editor').hidden=false;
  notify(manifest.assets.length?'拖曳移動，Shift 拖曳縮放，Ctrl 拖曳旋轉。':'目前使用佔位素材。Shift 拖曳縮放，Ctrl 拖曳旋轉。');
}
start();
