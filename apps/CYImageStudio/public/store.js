import {backgroundIds,scene,applyPreset,layout,groupOf} from './model.js';
function normalize(r) {
  const {id,mode,slot,name,createdAt,updatedAt,owner,version,legacyTime}=r;
  if(groupOf(mode)<0)return {id,mode,slot,name,createdAt,updatedAt,owner,version,legacyTime,layers:[]};
  return {id,mode,slot,name,createdAt,updatedAt,owner,version,legacyTime,
    ...layout(applyPreset(scene(mode),r)),thumbnail:r.doc?null:r.thumbnail};
}
// IndexedDB adapter. Each CY ID has an independent database; company files are never persisted.
const tables=['assets','layouts'];
export async function openStudio(owner) {
  if(!owner) throw Error('缺少使用者資料');
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('CYImageStudio:'+owner,2);
    req.onupgradeneeded=()=>{
      const db=req.result;
      if(db.objectStoreNames.contains('works'))db.deleteObjectStore('works');
      for(const t of tables)if(!db.objectStoreNames.contains(t)) db.createObjectStore(t,{keyPath:'id'});
      req.transaction.objectStore('assets').openCursor().onsuccess=e=>{
        const c=e.target.result;if(!c)return;
        if(c.key.startsWith('photo-'))c.delete();c.continue();
      };
      req.transaction.objectStore('layouts').openCursor().onsuccess=e=>{
        const c=e.target.result;if(!c)return;
        c.update(normalize(c.value));c.continue();
      };
    };
    req.onerror=()=>reject(req.error);req.onsuccess=()=>resolve(req.result);
  });
  function transact(names,write,run) {
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(names,write?'readwrite':'readonly');
      tx.onabort=()=>reject(tx.error);
      const request=run(name=>tx.objectStore(name));
      tx.oncomplete=()=>resolve(request?.result);
    });
  }
  function stamp(row,previous) {
    const now=new Date().toISOString();
    return {...row,version:1,id:row.id||crypto.randomUUID(),owner,
      createdAt:previous?.createdAt||row.createdAt||now,updatedAt:now};
  }
  function table(t) {
    return {
      list:()=>transact(t,false,get=>get(t).getAll()),
      ids:()=>transact(t,false,get=>get(t).getAllKeys()),
      get:id=>transact(t,false,get=>get(t).get(id)),
      remove:id=>transact(t,true,get=>get(t).delete(id)),
      async save(data) {
        const row=stamp(data,data.id?await this.get(data.id):null);
        await transact(t,true,get=>get(t).put(row));return row;
      }
    };
  }
  return {...Object.fromEntries(tables.map(t=>[t,table(t)])),
    async restore(data) {
      const rows=tables.flatMap(t=>data[t].map(r=>[t,stamp(r)]));
      await transact(tables,true,get=>{for(const [t,r] of rows) get(t).put(r)});
    }
  };
}

export async function backup(store) {
  const zip=new JSZip();
  const manifest={version:1,layouts:await store.layouts.list(),assets:[]};
  for(const {blob,...row} of await store.assets.list()) {
    if(!backgroundIds.flat().slice(1).includes(row.id))continue;
    const path='images/'+encodeURIComponent(row.id);
    zip.file(path,blob);manifest.assets.push({...row,path});
  }
  zip.file('manifest.json',JSON.stringify(manifest));
  return zip.generateAsync({type:'blob'});
}
export async function restore(store,file,personalBackgrounds) {
  const zip=await JSZip.loadAsync(file,{checkCRC32:true});
  const data=JSON.parse(await zip.file('manifest.json').async('string'));
  if(data.version!==1||!tables.every(t=>Array.isArray(data[t])&&data[t].every(r=>r.version===1&&typeof r.id==='string')))
    throw Error('不支援的備份版本');
  data.assets=data.assets.filter(r=>!r.id.startsWith('photo-'));
  data.layouts=data.layouts.map(normalize);
  for(const row of data.assets) {
    if(!personalBackgrounds.includes(row.id)) throw Error('無法覆蓋公司素材');
    row.blob=await zip.file(row.path).async('blob');
    const image=await createImageBitmap(row.blob);image.close();
  }
  await store.restore(data);
}
