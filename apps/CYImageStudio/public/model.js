export const tabs = ['首圖','規格圖','商品藝廊圖','自由創作'];
export const modes = [
  ['layout_1','layout_1_exclusive','layout_2_bs','layout_2_sb','layout_1_select'],
  ['spec_layout_1'], [1,2,3,4].map(n=>'gallery_layout_'+n), ['free']
];
export const labels = ['一行主標','一行主標＋標章','兩行主標（大＋小）','兩行主標（小＋大）'];
export const badges = ['金牌優質','金牌正品','銀牌正品','獨家經銷'];
export const backgroundIds = [['bg','bg2','bg3','bg4'],['spec_bg','spec_bg2','spec_bg3','spec_bg4'],
  [1,2,3,4].map(i=>'gallery_bg'+i),[1,2,3,4].map(i=>'free_bg'+i)];
export const groupOf = mode=>modes.findIndex(list=>list.includes(mode));
export const copy = structuredClone;
export const shadow = () => ({enabled:false,blur:20,x:5,y:8,opacity:0.4});

const unitWidth=ch=>ch.charCodeAt(0)>255?2:1;
export function inputWidth(s){
  let width=0;
  for(let i=0;i<s.length;i++)width+=unitWidth(s[i]);
  return width;
}
export function limit(s,max=Infinity){
  let n=0;
  for(let i=0;i<s.length;i++){
    n+=unitWidth(s[i]);
    if(n>max)return s.slice(0,i);
  }
  return s;
}
export function layer(id,label,left,top,size,opts={}){
  const {fields=[label],hints=[label],...rest}=opts;
  return {id,label,left,top,size,fields,hints,values:fields.map(()=>''),kind:'text',
    angle:0,scaleX:1,scaleY:1,color:'#000000',weight:700,...rest};
}
function stamp(id,left,top,width,height,hidden=false){
  return layer(id,id,left,top,0,{kind:'badge',asset:id.replace('galleryBadge','gallery_badge'),fields:[],width,height,hidden});
}
function content(id,n,x,y){
  return layer(id,'內文組'+n,x,y,40,{kind:'content',color:'#1a1a1a',align:'left',
    fields:['標題','第一行','第二行','第三行'].map(k=>'內文'+n+k),hints:['標題文字','內文第一行','內文第二行','內文第三行']});
}
export const types=['主標題','副標題','內文組','備註'];
export function free(type,n,top){
  const id='free-'+type+'-'+n;
  const l=type===2?content(id,n,80,top):layer(id,types[type]+n,80,top,[95,46,40,32][type]);
  return {...l,type,weight:type===1?500:700,color:type>=2?'#1a1a1a':'#000000',lineHeight:type===3?1:1.2};
}
export function arrange(layers){
  const groups=layers.filter(l=>l.type===2);
  groups.forEach((l,i)=>{l.left=[[],[80],[50,570],[30,393,756]][groups.length][i];l.top=groups[0].top});
}
const BADGE_SCALE=.8;
function hero(i){
  const first=[[83.84,94.1,230,.8027908550242839,.8],[89.93,181.89,230,.551,.534],
    [78.33846153846156,58.88389736691407,190,.6579923144340322,.6519772241468269],
    [93.6615384615385,60.61268091641762,120,.7844091884163197,.7833090602648555]];
  const title=(n,[x,y,size,scaleX,scaleY])=>layer('title'+n,'主標題'+n,x,y,size,{weight:900,scaleX,scaleY});
  const layers=[title(1,first[i===4?1:i])];
  if(i===2||i===3)layers.push(title(2,i===2?[90.30769230769215,205.65581420293267,120,.8264064754646856,.8252474464252035]:
    [88.31654195483827,181.65581420293267,190,.6579923144340322,.6519772241468269]));
  layers.push(layer('subTitle','最大賣點',540,i?387.7476923076923:388.24,54,{kind:'bubble',hints:['這行文字最多15個字含標點符號'],max:30,scaleX:1.067,scaleY:1.067}),
    layer('features','四大賣點',540,1011.07,40,{kind:'features',center:true,max:10,scaleX:1.278,scaleY:1.293,
      fields:['賣點1','賣點2','賣點3','賣點4'],hints:['第三賣點','第四賣點','第二賣點','第一賣點']}),
    stamp('logo',878.8936341942727,35.495384615384665,150.99813503649636,289.1453649635037));
  if(i===1||i===4){
    // 使用者 2026-12-16：一行＋標章的志遠標章縮為舊版的 BADGE_SCALE，主標題往上補滿、底部不變。
    const y=i===1?42.52:62.52,h=125.98478444632293,t=layers[0],line=230*1.13+1;
    layers.push(stamp(i===1?'exclusive':'select',i===1?82.32:66.32,y,368.7704615384616*BADGE_SCALE,h*BADGE_SCALE));
    const bottom=t.top+line*t.scaleY,top=y+h*BADGE_SCALE+(181.89-y-h),k=(bottom-top)/(line*t.scaleY);
    Object.assign(t,{top,scaleX:t.scaleX*k,scaleY:t.scaleY*k});
  }
  return layers;
}
function spec(){
  return [
    ['specTitle','規格名稱','規格名稱',772.2942533436232,82,1.0916987688153583],
    ['specSizeDesc','尺寸規格說明','長XXcm x 寬XXcm x 高XXcm',857.482590110031,44,1.0992669514972013],
    ['specSubTitle','適用情形或主要參數','適用於XXXX，如果沒有就是最重要參數',940.9608034238988,42,1.1009462717421867,'pill'],
    ['specNotes','注意事項','蝦皮店到店/超商取貨最多X包',1026.5093149307395,30,1.1860154011600261,'warning']
  ].map(([id,label,hint,y,size,s,kind='text'])=>layer(id,label,540,y,size,{kind,scaleX:s,scaleY:s,
    center:true,color:'#111111',lineHeight:id==='specSizeDesc'?1.3:1.2,hints:[hint]}));
}
function gallery(){
  return [layer('galleryTitle1','主標題1',25,20,95,{hints:['主標題第一行']}),
    layer('galleryTitle2','主標題2',25,125,95,{hints:['主標題第二行']}),
    layer('gallerySubTitle','副標題1',25,252,46,{hints:['副標題第一行'],weight:500}),
    layer('gallerySubTitle2','副標題2',25,308,46,{hints:['副標題第二行'],weight:500}),
    ...[1,2,3].map(n=>content('galleryContent'+n,n,60+(n-1)*340,700)),
    layer('galleryNotes','備註',60,930,32,{hints:['備註文字'],color:'#1a1a1a',lineHeight:1}),
    ...[1,2,3,4].map(n=>stamp('galleryBadge'+n,799.7139792847668,44.95575176426928,232.2932830651183,228.99500115547158,true))];
}
export function scene(mode,defaults=[]){
  const t=groupOf(mode),i=modes[t].indexOf(mode);
  const layers=[()=>hero(i),spec,gallery,()=>[80,230,380,900].map((y,k)=>free(k,1,y))][t]();
  const d={mode,layers,locked:true,bg:t===3?null:backgroundIds[t][t===2?i:0],ad:false,discount:false};
  const p=defaults.find(r=>r.mode===mode);
  return p?applyPreset(d,p):d;
}
const keys=['id','left','top','scaleX','scaleY','angle','width','height','hidden','align','color','type','original'];
export function layout(d){
  return {mode:d.mode,bg:d.bg,ad:d.ad,discount:d.discount,layers:d.layers.filter(l=>l.kind!=='photo')
    .map(l=>Object.fromEntries(keys.filter(k=>l[k]!=null).map(k=>[k,copy(l[k])])))};
}
export function applyPreset(d,row){
  const p=row.doc||row;
  if(p.bg!==undefined)d.bg=p.bg;
  d.ad=!!p.ad;d.discount=!!p.discount;
  const layers=p.layers.filter(l=>l.kind!=='photo');
  if(d.mode==='free')d.layers=layers.map((o,i)=>{
    const type=o.type??(o.kind==='content'?2:o.size===46?1:o.size===32?3:0);
    return {...free(type,Number(o.id.split('-').pop())||i+1,80),id:o.id};
  });
  for(const l of d.layers){
    const o=layers.find(o=>o.id.replace('gallery_badge','galleryBadge')===l.id);
    if(!o)continue;
    if(o.left!=null){
      for(const k of keys)if(o[k]!=null)l[k]=copy(o[k]);
    }else{
      l.left=o.x;l.top=o.y;l.angle=o.rotation||0;
      if(l.kind==='badge'){l.width=o.width??o.w??l.width;l.height=o.height??o.h??l.height}
      else{l.scaleY=o.scaleY??o.size/l.size;l.scaleX=o.scaleX??l.scaleY*(o.stretch||1)}
      if(o.hidden!=null)l.hidden=o.hidden;
      if(o.align)l.align=o.align;
      if(o.color)l.color=o.bodyColor||o.color;
    }
    const flag={logo:'showTaiwanLogo',exclusive:'showExclusive',select:'showSelect'}[l.id];
    if(flag&&p.flags?.[flag]!=null)l.hidden=!p.flags[flag];
  }
  d.layers.sort((a,b)=>layers.findIndex(o=>o.id===a.id)-layers.findIndex(o=>o.id===b.id));
  return d;
}
// Height of a hero top-group layer as Fabric measures it (single-line text: fontSize×1.13 plus the 1px stroke).
const heroHeight=l=>l.kind==='badge'?l.height:(l.size*1.13+1)*l.scaleY;
// Avoiding the ad strip lifts the four selling points by AD_LIFT. On the hero image the titles (with the 志遠 stamp on
// 一行＋標章) shrink by TITLE_SCALE so every layout keeps the same step between font sizes, the orange box moves up as
// far as that frees and the product photo band takes the rest. The 台灣製造 stamp shrinks to stay above the orange
// box; with the discount tag also avoided it is LOGO_BOTH of its size, right under the tag, and the orange box stops
// above it (使用者 2026-12-16).
const AD_LIFT=1011.07-899,TITLE_SCALE=.85,LOGO_BOTH=.5,ZONED=['features','subTitle','exclusive','select','title1','title2','logo'];
function liftHero(d){
  const get=id=>d.layers.find(l=>l.id===id),sub=get('subTitle'),logo=get('logo');
  const group=d.layers.filter(l=>['exclusive','select','title1','title2'].includes(l.id)&&!l.hidden);
  const top=Math.min(...group.map(l=>l.top)),bottom=Math.max(...group.map(l=>l.top+heroHeight(l)));
  const boxTop=sub.top-107.5*sub.scaleY/2,gap=boxTop-bottom,floor=Math.min(top,30),right=logo.left+logo.width;
  let lift=Math.min(AD_LIFT,boxTop-(floor+(bottom-top)*TITLE_SCALE+gap));
  if(d.discount&&!logo.hidden){
    const base=logo.original||logo;
    Object.assign(logo,{width:base.width*LOGO_BOTH,height:base.height*LOGO_BOTH,top:105});
    logo.left=right-logo.width;
    lift=Math.min(lift,boxTop-(logo.top+logo.height+12));
  }
  lift=Math.max(0,lift);sub.top-=lift;
  for(const l of group){
    l.top=floor+(l.top-top)*TITLE_SCALE;
    if(l.kind==='badge'){l.width*=TITLE_SCALE;l.height*=TITLE_SCALE}else{l.scaleX*=TITLE_SCALE;l.scaleY*=TITLE_SCALE}
  }
  const limit=boxTop-lift-12;
  if(!d.discount&&logo.top+logo.height>limit){
    const h=limit-logo.top,w=h*logo.width/logo.height;Object.assign(logo,{left:right-w,width:w,height:h});
  }
}
// Zones are recomputed from the layout's own positions every time either box changes, so the result does not
// depend on the order the two boxes were ticked.
export function toggleZone(d,key,on){
  d[key]=on;
  const layers=d.layers.filter(l=>ZONED.includes(l.id));
  for(const l of layers)if(l.original){Object.assign(l,l.original);delete l.original}
  if(!d.ad&&!d.discount)return;
  for(const l of layers)l.original={left:l.left,top:l.top,scaleX:l.scaleX,scaleY:l.scaleY,width:l.width,height:l.height};
  const logo=d.layers.find(l=>l.id==='logo'),features=d.layers.find(l=>l.id==='features');
  if(d.discount&&logo)Object.assign(logo,{left:916,top:105,width:114,height:219});
  if(d.ad&&features)features.top=899;
  if(d.ad&&groupOf(d.mode)===0&&logo)liftHero(d);
}
export function history(initial) {
  let state=initial;
  const past=[],future=[];
  function move(from,to) {
    if(from.length) { to.push(state); state=from.pop(); }
    return state;
  }
  return {get canUndo(){return !!past.length},get canRedo(){return !!future.length},get value(){return state}, checkpoint(){past.push(copy(state));future.length=0},
    replace(next){this.checkpoint();state=next},undo:()=>move(past,future),redo:()=>move(future,past)};
}
