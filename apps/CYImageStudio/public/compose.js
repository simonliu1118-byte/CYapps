const center={originX:'center',originY:'center'};
const fontFamily='Noto Sans TC';
const measure=document.createElement('canvas').getContext('2d');
export const ready=()=>Promise.all([500,700,900].map(w=>document.fonts.load(w+' 40px "Noto Sans TC"','商品圖')));
function width(value,size){
  measure.font='700 '+size+'px "Noto Sans TC"';
  return measure.measureText(value).width;
}
function text(value,fontSize,fill,props={}){
  return new fabric.Text(value,{fontFamily,fontSize,fill,fontWeight:700,lineHeight:1,...props});
}
function bubble(value,tail){
  const size=tail?54:42,h=tail?80:66,w=width(value,size)+(tail?70:60),fill=tail?'#e66a19':'#E05530';
  const parts=[new fabric.Rect({...center,width:w,height:h,rx:h/2,ry:h/2,fill})];
  if(tail)parts.push(new fabric.Polygon([{x:0,y:0},{x:35,y:0},{x:-15,y:28}],
    {originX:'center',left:w/2-60,top:h/2-2,fill}));
  parts.push(text(value,size,'white',{...center,top:2}));
  return new fabric.Group(parts,center);
}
function content(v,l){
  const [title,...body]=v.map(s=>s||' ');
  const w=width(title,40)+40,ws=body.map(s=>width(s,32)),max=Math.max(w,...ws);
  const x=n=>(max-n)*(l.align==='right'?1:l.align==='center' ? .5 : 0);
  return new fabric.Group([
    new fabric.Rect({width:w,height:64,left:x(w),rx:32,ry:32,fill:'#cc4c24'}),
    text(title,40,'white',{left:x(w)+20,top:12}),
    ...body.map((s,i)=>text(s,32,l.color,{left:x(ws[i]),top:80+45*i}))
  ]);
}
function warning(value,icon){
  const image=new fabric.Image(icon,{originY:'center'});
  image.scaleToHeight(34);
  const label=text(value,30,'#111111',{originY:'center'});
  const start=-(image.getScaledWidth()+10+label.width)/2;
  image.left=start;label.left=start+image.getScaledWidth()+10;
  return new fabric.Group([image,label],center);
}
function shape(l,v,assets){
  switch(l.kind){
    case 'photo':case 'badge':{
      const img=assets.get(l.asset);
      if(!img)return null;
      const o=new fabric.Image(img,l.center?center:{});
      if(l.shadow?.enabled)o.shadow=new fabric.Shadow({blur:l.shadow.blur,offsetX:l.shadow.x,
        offsetY:l.shadow.y,color:'rgba(0,0,0,'+l.shadow.opacity+')'});
      return o;
    }
    case 'warning':return warning(v[0],assets.get('warning'));
    case 'bubble':case 'pill':return bubble(v[0],l.kind==='bubble');
    case 'content':return content(v,l);
    default:return text(l.kind==='features'?v.filter(s=>s.trim()).join('｜'):v[0],l.size,l.color,
      {...(l.center?center:{}),fontWeight:l.weight,lineHeight:l.lineHeight||1.2});
  }
}
export function object(l,assets,preview,locked){
  const empty=l.fields.length&&!l.values.some(v=>v.trim());
  if(l.hidden||(!preview&&empty))return null;
  const o=shape(l,empty?l.hints:l.values,assets);
  if(!o)return null;
  const canEdit=!locked||l.kind==='photo';
  o.set({left:l.left,top:l.top,angle:l.angle,scaleX:l.width?l.width/o.width:l.scaleX,
    scaleY:l.height?l.height/o.height:l.scaleY,opacity:empty ? .3 : 1,selectable:canEdit,evented:canEdit,
    borderColor:'#C7247A',cornerColor:'#C7247A',transparentCorners:false,lockScalingFlip:true});
  o.layer=l;o.setCoords();return o;
}
export function capture(o){
  const l=o.layer;
  Object.assign(l,{left:o.left,top:o.top,angle:o.angle,scaleX:o.scaleX,scaleY:o.scaleY});
  if(l.kind==='badge'){l.width=o.width*o.scaleX;l.height=o.height*o.scaleY}
}
export function constrain(o,doc,rollback=false){
  o.setCoords();
  const {left,top,width,height}=o.getBoundingRect(true,true);
  const right=left+width,bottom=top+height;
  let dx=0,dy=0;
  if(doc.ad&&left<1000&&right>0&&bottom>940&&top<1080)dy=940-bottom;
  if(doc.discount&&left<1080&&right>860&&top+dy<100&&bottom+dy>0){
    if(right-860<100-top-dy||doc.ad&&height>840)dx=860-right;
    else dy=100-top;
  }
  if(rollback&&(dx||dy)&&o.valid)o.set(o.valid);
  else o.set({left:o.left+dx,top:o.top+dy});
  o.valid={left:o.left,top:o.top,angle:o.angle,scaleX:o.scaleX,scaleY:o.scaleY};
  o.setCoords();
}
export function renderCanvas(canvas,doc,assets,preview=false){
  canvas.clear();canvas.backgroundColor='#ffffff';
  const bg=assets.get(doc.bg);
  if(bg)canvas.backgroundImage=new fabric.Image(bg,{scaleX:1080/bg.width,scaleY:1080/bg.height});
  for(const l of doc.layers){
    const o=object(l,assets,preview,doc.locked);
    if(o){constrain(o,doc);canvas.add(o)}
  }
  canvas.renderAll();
}
export function output(doc,assets,size=1080,format='png'){
  const canvas=new fabric.StaticCanvas(null,{width:1080,height:1080,enableRetinaScaling:false,renderOnAddRemove:false});
  try{
    renderCanvas(canvas,doc,assets);
    return canvas.toDataURL({format,multiplier:size/1080,quality:.95});
  }finally{canvas.dispose()}
}
export async function image(source){
  const img=new Image();
  const url=typeof source==='string'?source:URL.createObjectURL(source);
  try{img.src=url;await img.decode()}finally{if(url.startsWith('blob:'))URL.revokeObjectURL(url)}
  return img;
}
export async function trim(file) {
  const img=await createImageBitmap(file);
  const c=document.createElement('canvas');
  c.width=img.width;c.height=img.height;
  const ctx=c.getContext('2d');ctx.drawImage(img,0,0);img.close();
  const {data}=ctx.getImageData(0,0,c.width,c.height);
  let left=c.width,top=c.height,right=-1,bottom=-1;
  for(let i=3;i<data.length;i+=4) if(data[i]) {
    const pixel=(i-3)/4,x=pixel%c.width,y=Math.floor(pixel/c.width);
    left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
  }
  if(right<0) throw Error('商品照完全透明');
  const cropped=document.createElement('canvas');
  cropped.width=right-left+1;cropped.height=bottom-top+1;
  cropped.getContext('2d').drawImage(c,-left,-top);
  return cropped;
}
