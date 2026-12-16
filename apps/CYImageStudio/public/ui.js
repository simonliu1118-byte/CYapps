export const $=id=>document.getElementById(id);
export function el(tag,text,cls) {
  const e=document.createElement(tag);
  if(text!=null) e.textContent=text;
  if(cls) e.className=cls;
  return e;
}
export function row(...children) {
  const e=el('div',null,'row');e.append(...children);return e;
}
export function button(name,action,cls='') {
  const e=el('button',name,'btn '+cls);e.onclick=action;return e;
}
export function input(type,value,change) {
  const e=el('input');e.type=type;
  if(type==='checkbox') e.checked=value;
  else if(value!=null) e.value=value;
  e.onchange=()=>change(type==='checkbox'?e.checked:type==='number'?e.valueAsNumber:e.value);
  return e;
}
export function label(text,field) {
  const e=el('label',text+' ');e.append(field);return e;
}
export function picker(accept,fn,multiple=false) {
  const f=el('input');f.type='file';f.accept=accept;f.multiple=multiple;
  f.onchange=()=>{if(f.files.length) fn([...f.files]);f.value=''};
  return f;
}

export function box(cls,...children){const b=row(...children);b.className=cls;return b}
export function check(name,on,fn){const l=el('label',null,'check');l.append(input('checkbox',on,fn),name);return l}
export function segments(names,index,fn,cls='segmented'){
  const group=box(cls);
  names.forEach((name,i)=>{
    const b=button(name,()=>{
      for(const c of group.children)c.classList.toggle('selected',c===b);
      fn(i);
    });
    b.className=i===index?'selected':'';group.append(b);
  });
  return group;
}
export function dialog(title,small=false){
  const modal=el('dialog'),body=box('stack'),actions=box('right');
  const close=()=>modal.close(),cancel=button('取消',close),x=button('×',close,'icon quiet');
  x.ariaLabel='關閉';
  modal.append(box('dialog dialog-surface'+(small?' small':''),box('dialog-head',el('h2',title),x),
    box('dialog-body',body),box('dialog-foot',cancel,actions)));
  modal.onclose=()=>modal.remove();document.body.append(modal);modal.showModal();
  return {body,actions,close,cancel,modal};
}
export function ask(title,message,action,fn){
  const a=dialog(title,true);a.body.append(message);
  a.actions.append(button(action,async()=>{a.close();await fn()},'primary'));
}
export function notify(message){
  const a=dialog('無法完成操作',true);
  a.body.append(message+' 請檢查輸入、檔案或連線後再試。');
  a.cancel.hidden=true;a.actions.append(button('知道了',a.close,'primary'));
}
window.onunhandledrejection=e=>notify(e.reason.message||'操作失敗');
export function img(src){const i=el('img');i.alt='';i.src=src;return i}
export function download(blob,name) {
  const a=el('a');a.download=name;a.href=URL.createObjectURL(blob);a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
export async function json(path) {
  const r=await fetch(path,{cache:'no-store'});
  if(!r.ok) throw Error('載入失敗，請重新登入');
  return r.json();
}
