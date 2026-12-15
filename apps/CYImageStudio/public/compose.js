import {bounds} from './model.js';
// Image composition. The one place that turns a template plus the user's values into pixels; app.js only wires the
// page to it. Runs in the browser on a 2D canvas context. Kept free of DOM lookups so it can be tested under Node.

export const FONT_STACK = '"Studio TC","PingFang TC","Microsoft JhengHei",sans-serif';
const MIN_FONT_SIZE = 12;

/** Largest size ≤ `size` at which `text` fits in `maxWidth`, measured with `measure(text, size)`. */
export function fitFontSize(measure, text, size, maxWidth) {
  let current = size;
  while (current > MIN_FONT_SIZE && measure(text, current) > maxWidth) current -= 2;
  return Math.max(current, MIN_FONT_SIZE);
}


function text(ctx,value,w,h,size,weight,color,align='left',rows=2) {
  if(!value||w<=0) return;
  const font=n=>weight+' '+n+'px '+FONT_STACK;
  const measure=(v,n)=>{ctx.font=font(n);return ctx.measureText(v).width};
  let lines=[value];
  if(rows>1&&measure(value,size)>w*1.4) {
    const chars=Array.from(value),half=Math.ceil(chars.length/2);
    lines=[chars.slice(0,half).join(''),chars.slice(half).join('')];
  }
  const n=Math.min(h/lines.length/1.13,...lines.map(line=>fitFontSize(measure,line,size,w)));
  ctx.font=font(n);
  ctx.fillStyle=color;ctx.textAlign=align;ctx.textBaseline='middle';
  lines.forEach((line,i)=>ctx.fillText(line,align==='center'?w/2:align==='right'?w:0,h/2+(i-(lines.length-1)/2)*n*1.13,w));
}

function pill(ctx,l,w,h,size,value,tail=false) {
  ctx.font='700 '+size+'px '+FONT_STACK;
  const width=Math.min(w,ctx.measureText(value).width+size*1.32);
  const x=(w-width)/2;
  ctx.fillStyle=l.color;
  ctx.beginPath();ctx.roundRect(x,0,width,h,h/2);ctx.fill();
  if(tail) {
    const right=x+width-h*.8;
    ctx.beginPath();ctx.moveTo(right-20,h-4);ctx.lineTo(right+20,h-4);
    ctx.lineTo(right-35,h*1.32);ctx.fill();
  }
  ctx.save();ctx.translate(x+size*.55,0);
  text(ctx,value,width-size*1.1,h,size,700,'#ffffff','center',1);ctx.restore();
}

function paint(ctx,l,image) {
  const {w,h,size,values:v,color}=l;
  if(image) {
    if(l.shadow?.enabled) {
      const s=l.shadow,scale=ctx.canvas.width/1080;
      ctx.shadowBlur=s.blur*scale;ctx.shadowOffsetX=s.x*scale;ctx.shadowOffsetY=s.y*scale;
      ctx.shadowColor='rgba(0,0,0,'+s.opacity+')';
    }
    ctx.drawImage(image,0,0,w,h);
    return;
  }
  if(l.kind==='badge') {
    ctx.fillStyle='#ececf1';ctx.fillRect(0,0,w,h);
    text(ctx,'標章佔位',w,h,size,700,'#666879','center',1);return;
  }
  if(l.kind==='content') {
    const unit=h/205;
    ctx.font='700 '+size+'px '+FONT_STACK;
    const width=Math.min(w,ctx.measureText(v[0]).width+40*unit);
    ctx.save();
    ctx.translate(l.align==='center'?(w-width)/2:l.align==='right'?w-width:0,0);
    if(v[0]) pill(ctx,l,width,64*unit,size,v[0]);
    ctx.restore();
    for(let i=1;i<4;i++) {
      ctx.save();ctx.translate(0,(75+(i-1)*44)*unit);
      text(ctx,v[i],w,40*unit,32*unit,700,l.bodyColor||'#1a1a1a',l.align||'left',1);ctx.restore();
    }
    return;
  }
  if(l.kind==='features') {
    text(ctx,v.filter(Boolean).join('｜'),w,h,size,700,color,'center',1);return;
  }
  if(!v[0]) return;
  if(l.kind==='bubble'||l.kind==='pill') {
    pill(ctx,l,w,l.kind==='bubble'?h*.755:h,size,v[0],l.kind==='bubble');return;
  }
  if(l.id==='specNotes') {
    ctx.font='700 '+size+'px '+FONT_STACK;
    const side=size*34/30, gap=size/3;
    const width=Math.min(w-side-gap,ctx.measureText(v[0]).width);
    ctx.translate((w-width-side-gap)/2,0);
    ctx.fillStyle='#e05530';ctx.beginPath();
    ctx.moveTo(side/2,(h-side)/2);ctx.lineTo(side,(h+side)/2);ctx.lineTo(0,(h+side)/2);ctx.fill();
    text(ctx,'!',side,h*1.13,size*.8,900,'white','center',1);
    ctx.translate(side+gap,0);text(ctx,v[0],width,h,size,700,color,'left',1);
    return;
  }
  const stretch=l.stretch||1;
  ctx.scale(stretch,1);
  text(ctx,v[0],w/stretch,h,size,l.weight,color,l.center?'center':'left');
}

// Both the preview and every export go through this compositor. Guides are opt-in.
export function draw(ctx,doc,images,selected,lines={}) {
  const {width,height}=ctx.canvas;
  ctx.save();ctx.fillStyle='white';ctx.fillRect(0,0,width,height);
  const scale=Math.min(width,height)/1080;
  ctx.translate((width-1080*scale)/2,(height-1080*scale)/2);
  ctx.scale(scale,scale);
  if(images.get(doc.bg)) ctx.drawImage(images.get(doc.bg),0,0,1080,1080);
  for(const l of doc.layers) {
    if(l.hidden) continue;
    ctx.save();ctx.translate(l.x,l.y);ctx.rotate(l.rotation*Math.PI/180);
    if(l.center) ctx.translate(-l.w/2,-l.h/2);
    paint(ctx,l,images.get(l.asset));ctx.restore();
  }
  if(selected&&!selected.hidden) {
    const b=bounds(selected);
    ctx.strokeStyle='#c7247a';ctx.lineWidth=3;
    ctx.save();ctx.translate(b.x,b.y);ctx.rotate(selected.rotation*Math.PI/180);
    ctx.strokeRect(-selected.w/2,-selected.h/2,selected.w,selected.h);
    ctx.restore();ctx.setLineDash([8,6]);
    if(lines.x!=null) ctx.strokeRect(lines.x,0,0,1080);
    if(lines.y!=null) ctx.strokeRect(0,lines.y,1080,0);
  }
  ctx.restore();
}

export function canvasFor(doc,images,width=1080,height=width) {
  const c=document.createElement('canvas');
  c.width=width;c.height=height;draw(c.getContext('2d'),doc,images);
  return c;
}
export const encode=(c,type='image/png')=>new Promise((resolve,reject)=>
  c.toBlob(b=>b?resolve(b):reject(Error('圖片編碼失敗')),type,.95));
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
  return encode(cropped);
}
