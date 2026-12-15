export const tabs = ['首圖','規格圖','商品藝廊圖','自由創作'];
export const modes = [
  ['layout_1','layout_1_exclusive','layout_2_bs','layout_2_sb','layout_1_select'],
  [1,2,3,4].map(n=>'spec_layout_'+n), [1,2,3,4].map(n=>'gallery_layout_'+n), ['free']
];
export const labels = ['一行主標','一行主標＋標章','兩行主標（大＋小）','兩行主標（小＋大）'];
export const badges = ['金牌優質','金牌正品','銀牌正品','獨家經銷'];
export const backgroundIds = [['bg','bg2','bg3','bg4'],['spec_bg','spec_bg2','spec_bg3','spec_bg4'],
  [1,2,3,4].map(i=>'gallery_bg'+i),[1,2,3,4].map(i=>'free_bg'+i)];
export const groupOf = mode=>modes.findIndex(list=>list.includes(mode));
export const copy = structuredClone;
export const shadow = () => ({enabled:false,blur:20,x:5,y:8,opacity:0.4});
// Example text is only a placeholder: every field starts empty, like the GAS version.
export function layer(id,label,x,y,w,h,size,extra={}) {
  const {values,...rest}=extra, placeholders=values||[label];
  return {id,label,x,y,w,h,size,weight:700,color:'#000000',rotation:0,kind:'text',
    fields:[label],...rest,placeholders,values:placeholders.map(()=>'')};
}
export function content(id,n,x,y,w=435) {
  return layer(id,'內文'+n,x,y,w,205,40,{kind:'content',color:'#cc4c24',
    fields:['標題','第一行','第二行','第三行'].map(k=>'內文'+n+k),
    values:['標題文字','內文第一行','內文第二行','內文第三行']});
}
function badge(id,name,x,y,w,h) {
  return layer(id,name,x,y,w,h,30,{kind:'badge',asset:id,fields:[],values:[]});
}
export function scene(mode,defaults=[]) {
  const tab=groupOf(mode), index=modes[tab].indexOf(mode);
  const layers=[];
  if(tab===0) {
    const mark=index===1||index===4, two=index===2||index===3;
    const [x,y,size]=[[83.84,94.1,184],[89.93,181.89,123],[78.34,58.88,124],
      [93.66,60.61,94],[89.93,181.89,123]][index];
    layers.push(layer('title1','主標題1',x,y,777,size*1.13,size,{weight:900}));
    if(two) {
      const small=index===2;
      layers.push(layer('title2','主標題2',small?90.31:88.32,small?205.66:181.66,
        770,small?112:140,small?99:124,{weight:900}));
    }
    layers.push(layer('subTitle','最大賣點',540,mark||two?387.75:388.24,960,113,57.62,
      {center:true,kind:'bubble',color:'#e66a19',values:['這行文字最多15個字含標點符號']}),
      layer('features','四大賣點',540,1011.07,1010,61,51.72,{center:true,kind:'features',
        fields:['賣點1','賣點2','賣點3','賣點4'],values:['第三賣點','第四賣點','第二賣點','第一賣點']}),
      badge('logo','台灣製造',878.89,35.5,151,289.15));
    if(mark) layers.push(index===1?badge('exclusive','志遠獨家',82.32,42.52,368.77,125.98):
      badge('select','志遠嚴選',66.32,62.52,368.77,125.98));
  } else if(tab===1) {
    const coords=[[540,772.294,857.483,940.961,1026.509],[540,89,182,274,1016],
      [280,385,484,585,1005],[795,385,484,585,1005]][index];
    const [x,a,b,c,d]=coords, w=index>1?490:980;
    const center={center:true,color:'#111111'};
    layers.push(layer('specTitle','規格名稱',x,a,w,102,89.52,center),
      layer('specSizeDesc','尺寸規格說明',x,b,w,60,48.37,{...center,values:['長XXcm x 寬XXcm x 高XXcm']}),
      layer('specSubTitle','適用情形或主要參數',x,c,w,73,46.24,{center:true,kind:'pill',color:'#e05530',values:['適用於XXXX，如果沒有就是最重要參數']}),
      layer('specNotes','注意事項',540,d,970,70,35.58,{...center,values:['蝦皮店到店/超商取貨最多X包']}));
  } else if(tab===2) {
    const x=index===1?465:25;
    for(let i=0;i<2;i++) layers.push(layer('galleryTitle'+(i+1),'主標題'+(i+1),x,20+i*105,560,108,95,{values:[i?'主標題第二行':'主標題第一行']}));
    for(let i=0;i<2;i++) layers.push(layer('gallerySubTitle'+(i?'2':''),'副標題'+(i+1),x,252+i*56,555,54,46,{weight:500,values:[i?'副標題第二行':'副標題第一行']}));
    for(let i=0;i<3;i++) layers.push(index===0?content('galleryContent'+(i+1),i+1,60+i*340,700,320):
      content('galleryContent'+(i+1),i+1,index===3?585:index===2?54:x,374+i*210));
    layers.push(layer('galleryNotes','備註',60,index===0?930:1016,980,44,32,{color:'#1a1a1a'}));
    badges.forEach((name,i)=>layers.push({...badge('gallery_badge'+(i+1),name,index===1?54:799.714,44.956,232.293,228.995),hidden:true}));
    layers.push({...badge('logo','台灣製造',878.89,35.5,151,289.15),hidden:true});
  }
  const doc={mode,layers,locked:tab!==3,bg:tab<2?backgroundIds[tab][0]:null};
  const preset=defaults.find(v=>v.mode===mode);
  return preset?applyPreset(doc,preset):doc;
}

// Legacy image dimensions are already scaled. Text stores scale relative to the GAS font.
export function applyPreset(doc,preset) {
  const result=copy(doc);
  for(const l of result.layers) {
    const p=preset.layers.find(p=>p.id.replace('galleryBadge','gallery_badge')===l.id);
    if(!p) continue;
    const baseSize={title1:doc.mode==='layout_2_bs'?190:doc.mode==='layout_2_sb'?120:230,
      title2:doc.mode==='layout_2_bs'?120:190,features:40,subTitle:54,specTitle:82,specSizeDesc:44,
      specNotes:30,specSubTitle:42}[l.id]||l.size;
    const ratio=baseSize*p.scaleY/(l.size||1);
    Object.assign(l,{x:p.x,y:p.y,rotation:p.rotation,w:p.width??l.w,h:p.height??l.h*ratio,
      size:baseSize*p.scaleY,stretch:p.scaleX/p.scaleY});
    const flag={logo:'showTaiwanLogo',exclusive:'showExclusive',select:'showSelect'}[l.id];
    if(flag && preset.flags?.[flag]!=null) l.hidden=!preset.flags[flag];
  }
  return result;
}
export function history(initial) {
  let state=initial;
  const past=[],future=[];
  function move(from,to) {
    if(from.length) { to.push(state); state=from.pop(); }
    return state;
  }
  return {get value(){return state}, checkpoint(){past.push(copy(state));future.length=0},
    replace(next){this.checkpoint();state=next},undo:()=>move(past,future),redo:()=>move(future,past)};
}
export function bounds(l) {
  const a=l.rotation*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
  const dx=l.center?0:l.w/2,dy=l.center?0:l.h/2;
  return {x:l.x+c*dx-s*dy,y:l.y+s*dx+c*dy,c,s,rx:(Math.abs(c*l.w)+Math.abs(s*l.h))/2,
    ry:(Math.abs(s*l.w)+Math.abs(c*l.h))/2};
}
export function hit(l,x,y) {
  const b=bounds(l),dx=x-b.x,dy=y-b.y;
  return !l.hidden&&Math.abs(dx*b.c+dy*b.s)<=l.w/2&&Math.abs(dy*b.c-dx*b.s)<=l.h/2;
}
export function snap(layer,others,tolerance=7) {
  const b=bounds(layer),lines={};
  for(const k of ['x','y']) {
    const r='r'+k, targets=[540,0,1080];
    for(const item of others) if(!item.hidden&&item!==layer) {
      const box=bounds(item);
      targets.push(box[k],box[k]-box[r],box[k]+box[r]);
    }
    let best=tolerance,delta=0;
    for(const target of targets) for(const edge of [b[k],b[k]-b[r],b[k]+b[r]]) {
      if(Math.abs(target-edge)<best){best=Math.abs(target-edge);delta=target-edge;lines[k]=target}
    }
    layer[k]+=delta;
  }
  return lines;
}
