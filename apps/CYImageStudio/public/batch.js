import {scene,modes,copy,groupOf,free,limit} from './model.js';
export function parseRows(source,sep=',') {
  const rows=[];let row=[],value='',quoted=false;
  const input=source.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  for(let i=0;i<input.length;i++) {
    const ch=input[i];
    if(ch==='"') {
      if(quoted&&input[i+1]==='"'){value+='"';i++}
      else quoted=!quoted;
    } else if(!quoted&&(ch===sep||ch==='\n')) {
      row.push(value);value='';
      if(ch==='\n'){rows.push(row);row=[]}
    } else value+=ch;
  }
  if(quoted) throw Error('引號未成對');
  if(value||row.length) rows.push([...row,value]);
  return rows;
}
export async function excel(file) {
  const zip=await JSZip.loadAsync(file);
  async function xml(path) {
    const entry=zip.file(path);
    if(!entry) throw Error('無法讀取 Excel 工作表');
    const doc=new DOMParser().parseFromString(await entry.async('string'),'application/xml');
    if(doc.querySelector('parsererror')) throw Error('Excel 格式錯誤');
    return doc;
  }
  const book=await xml('xl/workbook.xml'),rels=await xml('xl/_rels/workbook.xml.rels');
  const id=book.querySelector('sheet').getAttribute('r:id');
  const target=[...rels.querySelectorAll('Relationship')].find(r=>r.getAttribute('Id')===id).getAttribute('Target');
  const sheet=await xml(target.startsWith('/')?target.slice(1):'xl/'+target);
  const strings=zip.file('xl/sharedStrings.xml')?
    [...(await xml('xl/sharedStrings.xml')).querySelectorAll('si')].map(n=>n.textContent):[];
  return [...sheet.querySelectorAll('sheetData row')].map(row=>{
    const result=[];
    for(const cell of row.querySelectorAll('c')) {
      const col=cell.getAttribute('r').replace(/\d/g,'');
      const i=[...col].reduce((n,c)=>26*n+c.charCodeAt(0)-64,0)-1;
      const raw=cell.querySelector('v,is')?.textContent||'';
      result[i]=cell.getAttribute('t')==='s'?strings[Number(raw)]:raw;
    }
    return result;
  });
}
export function products(rows,current,defaults) {
  const table=rows.filter(row=>row.some(v=>v?.trim()));
  if(!table.length) throw Error('請先輸入商品資料');
  const headers=table[0].includes('商品名稱')?table.shift():['商品名稱','圖片檔名','版型','最大賣點','賣點1','賣點2','賣點3','賣點4'];
  return table.map((row,index)=>{
    const data=Object.fromEntries(Array.from(headers,(k,i)=>[k?.trim(),row[i]]));
    const mode=data['版型']?.trim()||current.mode;
    if(groupOf(mode)<0) throw Error('第 '+(index+1)+' 筆版型代碼錯誤');
    const doc=mode===current.mode?copy(current):scene(mode,defaults);
    const position=doc.layers.find(l=>l.kind==='photo');
    doc.layers=doc.layers.filter(l=>l.kind!=='photo');
    const name=data['商品名稱']||'商品'+(index+1);
    if(mode==='free'&&!doc.layers.some(l=>l.kind==='text')) doc.layers.push(free(0,1,80,80));
    const title=doc.layers.find(l=>['title1','galleryTitle1','specTitle'].includes(l.id))||doc.layers.find(l=>l.kind==='text');
    if(title) title.values[0]=name;
    for(const l of doc.layers) l.fields.forEach((field,i)=>{
      if(data[field]!=null&&data[field]!=='') l.values[i]=limit(data[field],l.max);
    });
    return {name,position,filename:data['圖片檔名']?.trim()||name,doc};
  });
}
export const templateColumns=[...new Set(['商品名稱','圖片檔名','版型',
  ...modes.flat().flatMap(m=>scene(m).layers.flatMap(l=>l.fields))])];
