import {modes,groupOf,badges,types,inputWidth,limit,toggleZone} from './model.js';
import {$,el,box,check,button,segments} from './ui.js';
let current=0;
export function fields(d,{change,switchMode,paint,checkpoint,add,remove}){
  const t=groupOf(d.mode),index=modes[t].indexOf(d.mode);
  const get=id=>d.layers.find(l=>l.id===id);
  const panel=$('fields');panel.replaceChildren();
  function section(title,...nodes){
    const body=box('stack',...nodes),h=el('h3');h.append(title);
    panel.append(box('section',h,body));return body;
  }
  function field(l,i=0,count){
    const f=el('input',null,'input');f.type='text';
    if(!l){f.disabled=true;f.placeholder='主標題2';return f}
    f.placeholder=l.hints[i];f.ariaLabel=l.fields[i];f.value=l.values[i];f.disabled=!!l.hidden;
    let saved=false;
    const update=()=>{
      const value=limit(f.value,l.max);
      if(f.value!==value)f.value=value;
      if(value===l.values[i])return;
      if(!saved){checkpoint();saved=true}
      l.values[i]=value;
      if(count)count.textContent=inputWidth(value)+'／'+l.max;
      paint();
    };
    f.oninput=e=>{if(!e.isComposing)update()};
    f.addEventListener('compositionend',update);f.onblur=()=>saved=false;return f;
  }
  function inputs(l){return l.fields.map((_,i)=>field(l,i))}
  function toggle(l,name){return check(name,!l.hidden,v=>change(()=>l.hidden=!v))}
  if(t===0||t===2){
    const cards=box('layout-cards');
    modes[t].slice(0,4).forEach((mode,i)=>{
      const thumb=box('thumb'+(t?' gallery':''));
      if(t)thumb.textContent=i+1;
      else {
        thumb.append(el('i'),el('u'),el('b'),el('s'));
        if(i===1)thumb.append(el('em'));
        if(i>1)thumb.firstChild.after(el('i'));
      }
      const name=t?'版型 '+(i+1):['一行主標','一行＋標章','兩行 大＋小','兩行 小＋大'][i];
      const b=button(name,()=>switchMode(mode));
      b.className='layout-card'+((index===4?1:index)===i?' selected':'');
      b.prepend(thumb);b.ariaLabel=name;cards.append(b);
    });
    const area=section('版型',cards);
    if(!t)for(const [key,label] of [['ad','避開蝦皮下方廣告條'],['discount','避開右上折扣標']])
      area.append(check(label,d[key],v=>change(()=>toggleZone(d,key,v))));
  }
  if(t===0){
    const enabled=index===1||index===4;
    const stamps=segments(['志遠獨家','志遠嚴選'],enabled?(index===4?1:0):-1,i=>switchMode(modes[0][i?4:1]));
    for(const b of stamps.children)b.disabled=!enabled;
    section('標章',toggle(get('logo'),'台灣製造標章'),el('small','志遠標章（限一行＋標章）','muted'),stamps);
    section('主標題',field(get('title1')),field(get('title2')));
    const count=el('span',inputWidth(get('subTitle').values[0])+'／'+get('subTitle').max,'count');
    section('橘框最大賣點',field(get('subTitle'),0,count)).previousSibling.append(count);
    section('底部四大賣點',box('grid4',...inputs(get('features')))).previousSibling.append(el('span','每格最多 5 字','count'));
  }else if(t===1){
    for(const id of ['specTitle','specSizeDesc','specSubTitle'])section(get(id).label,field(get(id)));
    section(toggle(get('specNotes'),'注意事項或數量限制'),field(get('specNotes')));
  }else if(t===2){
    const stamps=[1,2,3,4].map(n=>get('galleryBadge'+n));
    section('標章',segments(['無',...badges],1+stamps.findIndex(l=>!l.hidden),i=>change(()=>stamps.forEach((l,j)=>l.hidden=j+1!==i)),'segmented badges'));
    section('主標題',field(get('galleryTitle1')),field(get('galleryTitle2')));
    section('副標題',field(get('gallerySubTitle')),field(get('gallerySubTitle2')));
    const list=[1,2,3].map(i=>get('galleryContent'+i)),chosen=list[current];
    const nav=segments(list.map((l,i)=>'內文 '+(i+1)),current,i=>{current=i;change(null)},'tabs');
    list.forEach((l,i)=>{if(l.hidden)nav.children[i].append(el('span','隱藏','tag'))});
    section('內文組',nav,toggle(chosen,'顯示這組'),...inputs(chosen));
    section('備註',field(get('galleryNotes')));
  }else{
    const grid=box('grid2');
    types.forEach((name,i)=>{
      const b=button('＋ '+name,()=>add(i));b.disabled=d.layers.filter(l=>l.type===i).length>=3;grid.append(b);
    });
    section('加入文字',grid);
    for(const l of d.layers.filter(l=>l.type!=null)){
      const area=section(l.label,...inputs(l));
      area.previousSibling.append(button('移除',()=>remove(l),'quiet small'));
    }
  }
}